/**
 * Store ids a written cleanup change took off a book (2026-12-22, the manga-library repair of
 * novel ids on 18 manga): no other pass puts them back.
 *
 * Proven on a working copy: once the repair took the novel's BOOK☆WALKER id off さくら荘 2-7 and
 * ゾンビ 1-2, More direct links' next daily pass proposed it again automatically (rule A, stage 4's
 * stored pick). Over the whole history of applied changes the same happened between cards (Store
 * links in a series put back 6 ISBNs Ids on several books took off; More direct links 2 ids Ids of
 * another volume took off). Stage 4 already refuses such ids (`Stage4Analysis.takenOff`).
 *
 * Two holds, never a new value:
 * - `repairRemoved`: a value the repair step took off (`decided_by 'repair'`: `cli cleanup
 *   data-repair`, a value proven wrong) is refused by every card's "never again" check
 *   (`Stage4Analysis.chosenAway`).
 * - `putsBack` (the write planner, `Stage2Batches.plan`, every stage-2 and stage-4 write): a change
 *   that adds an id a written change of another pass took off the same book is set aside. A card
 *   deciding again what it took off itself, a proven put-back (`evidence.restored`, Ids of another
 *   volume) and the user's own changes are not held, except over a repair's removal.
 */
import type Database from 'better-sqlite3';

export const TAKEN_OFF_REASON =
  'Puts back a store id that a written cleanup change took off this book';

type Ids = Record<string, string>;

function parseIds(json: string | null): Ids {
  if (!json) return {};
  try {
    const v = JSON.parse(json) as unknown;
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Ids) : {};
  } catch {
    return {};
  }
}

/** The pass a change belongs to: its analysis id up to the first ':' (stage 4's own analysis is an id of its own). */
export function passOf(analysisId: string | null): string {
  if (!analysisId) return '?';
  const i = analysisId.indexOf(':');
  return i < 0 ? 'stage4' : analysisId.slice(0, i);
}

export interface TakenOff {
  key: string;
  value: string;
  pass: string;
  repair: boolean;
}

/** Every (key, value) a written identifiers change took off the book, with the pass that did. */
export function takenOffIds(
  db: Database.Database,
  libraryId: string,
  uuid: string,
): Map<string, TakenOff> {
  const out = new Map<string, TakenOff>();
  const rows = db
    .prepare(
      `SELECT old_json, new_json, analysis_id, decided_by FROM proposed_changes INDEXED BY proposed_changes_book
       WHERE library_id = ? AND calibre_uuid = ? AND field = 'identifiers' AND state = 'applied'
       ORDER BY updated_at, id`,
    )
    .all(libraryId, uuid) as {
    old_json: string | null;
    new_json: string | null;
    analysis_id: string | null;
    decided_by: string | null;
  }[];
  for (const r of rows) {
    const o = parseIds(r.old_json);
    const n = parseIds(r.new_json);
    for (const [k, v] of Object.entries(o)) {
      if (!v || n[k] === v) continue;
      out.set(`${k}\n${v}`, {
        key: k,
        value: v,
        pass: passOf(r.analysis_id),
        repair: r.decided_by === 'repair',
      });
    }
  }
  return out;
}

/** The values the repair step took off the book: no pass proposes them again. */
export function repairRemoved(
  db: Database.Database,
  libraryId: string,
  uuid: string,
): (key: string, value: string) => boolean {
  const gone = takenOffIds(db, libraryId, uuid);
  return (key, value) => !!gone.get(`${key}\n${value}`)?.repair;
}

/**
 * Whether an identifiers change puts back an id a written change of another pass took off (see
 * above). The ids it adds are those of `new` that `old` lacks.
 */
export function putsBack(
  db: Database.Database,
  row: {
    library_id: string;
    calibre_uuid: string;
    old_json: string | null;
    new_json: string | null;
    evidence_json: string | null;
    analysis_id: string | null;
    decided_by: string | null;
  },
): boolean {
  // The user's own changes and the repair list itself are never held.
  if (row.decided_by === 'you' || row.decided_by === 'user' || row.decided_by === 'repair')
    return false;
  let restored = false;
  try {
    const ev = row.evidence_json ? (JSON.parse(row.evidence_json) as { restored?: unknown }) : {};
    restored = ev?.restored === 1;
  } catch {
    // unreadable evidence: judged by its ids alone
  }
  const o = parseIds(row.old_json);
  const added = Object.entries(parseIds(row.new_json)).filter(([k, v]) => v && o[k] !== v);
  if (!added.length) return false;
  const gone = takenOffIds(db, row.library_id, row.calibre_uuid);
  if (!gone.size) return false;
  const mine = passOf(row.analysis_id);
  return added.some(([k, v]) => {
    const t = gone.get(`${k}\n${v}`);
    // A repair's removal is proven wrong: nothing puts it back. Another pass's removal may be put
    // back by that pass itself or by a proven restore.
    return !!t && (t.repair || (t.pass !== mine && !restored));
  });
}
