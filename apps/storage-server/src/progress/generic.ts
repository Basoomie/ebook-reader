/**
 * Reading a saved progress object the same way for every stage and pass: its step (`phase`), the
 * bar's count for that step, and the values whose change means work went on (counts and
 * cursors, never times or error counts: a job that retries the same thing in a loop keeps them
 * moving without getting anywhere).
 */

type Obj = Record<string, unknown>;

export function isObj(v: unknown): v is Obj {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function num(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

/** done/total of an object, if it has both. */
function pair(o: unknown, done = 'done', total = 'total'): { done: number; total: number } | null {
  if (!isObj(o)) return null;
  const d = num(o[done]);
  const t = num(o[total]);
  return d !== null && t !== null ? { done: d, total: t } : null;
}

/**
 * The bar's count for the step `phase` of `p`: counts[phase], <phase>Done/<phase>Total,
 * done/total, the step's own object, then the first <x>Done/<x>Total still under way.
 */
export function genericCount(p: Obj, phase = p.phase): { done: number; total: number } | null {
  const ph = typeof phase === 'string' ? phase : null;
  if (ph) {
    const c = isObj(p.counts) ? pair(p.counts[ph]) : null;
    if (c && c.total > 0) return c;
    const named = pair(p, `${ph}Done`, `${ph}Total`);
    if (named && named.total > 0) return named;
  }
  const own = pair(p);
  if (own && own.total > 0) return own;
  if (ph) {
    // The step's own object: { done | answered | rows, total | totalRows } (the passes).
    for (const [d, t] of [
      ['done', 'total'],
      ['read', 'total'],
      ['answered', 'total'],
      ['rows', 'totalRows'],
      ['series', 'totalSeries'],
    ]) {
      const sub = pair(p[ph], d, t);
      if (sub && sub.total > 0) return sub;
    }
  }
  for (const k of Object.keys(p)) {
    const m = /^(.*)Done$/.exec(k);
    if (!m) continue;
    const d = num(p[k]);
    const t = num(p[`${m[1]}Total`]);
    if (d !== null && t !== null && t > 0 && d < t) return { done: d, total: t };
  }
  return null;
}

const MOVING =
  /(done|Done|cursor|Cursor|phase|Phase|part|Part|stage|Stage|total|Total|answered|Answered|sent|queued|decided|Decided|proposed|Proposed|written|applied|left|Left)$/;
const NEVER =
  /(At|Ms|Since|Error|Errors|errors|error)$|^(times|pace|marks|labeledIds|groupMarks|scope|betterOf|modelsStart|cost|gate|counts)$/;

/**
 * Every count and cursor of `p` (three levels deep, arrays left out), as "path=value", sorted:
 * a change of any of them is work done.
 */
export function genericMarks(p: Obj, depth = 3, path = ''): string[] {
  const out: string[] = [];
  for (const [k, v] of Object.entries(p)) {
    if (NEVER.test(k)) continue;
    const at = path ? `${path}.${k}` : k;
    if ((typeof v === 'number' || typeof v === 'string') && MOVING.test(k)) out.push(`${at}=${v}`);
    else if (isObj(v) && depth > 1) out.push(...genericMarks(v, depth - 1, at));
  }
  return path ? out : out.sort();
}
