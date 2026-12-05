/**
 * Writes made on a stale base, and their repair (2026-12-04).
 *
 * Until 2026-12-04 a field change's check before the write took any value the cleanup had
 * written as "not a user's edit" (`Stage2Batches.matchingOld`), whichever stage wrote it. So a
 * proposal of one stage made before another stage wrote that field was written whole over the
 * newer value: an older decision over a newer one. Found at stage 4 On: jl's stage-2 batch
 * 4b15bab7 took off the store links stage 4 had written an hour before on 2 books (proposed by
 * stage 2 before stage 4 wrote them); on 2026-11-23 stage 2's batch 08319304 wrote 10 titles it
 * had decided on 11-15 over stage 4's of 11-21.
 *
 * The check is fixed (only the same stage's own write counts). This finds the writes it let
 * through that still stand and proposes, under the stage that was written over, what the
 * write took away, as the check would have left it:
 *  - a whole value only where the value written over was the newer decision (its proposal made
 *    after the stale proposal). Where the stale proposal was the newer one (decided from the
 *    older value's equal, e.g. a spacing the other stage normalized), its write stands;
 *  - only while Calibre holds what the stale write wrote (applied_values still that batch's),
 *    the write was not undone and the field is not the user's;
 *  - store ids (identifiers), whatever the dates: only the ids the write lost: ids the value
 *    written over held that the stale proposal never meant to change (its own old value didn't
 *    hold them as they were); every other change of that write stays (an ISBN it took off);
 *  - any other field: the newer value whole, as a review item (never written by itself: the
 *    value now may be as good, e.g. a real subtitle the newer value lacked), and not when the
 *    stage has an open proposal of that field already (it proposes again by itself);
 *  - never a cover (a picture, not a value: listed only), never stage 5's tags (applied to what Calibre holds at the write, never on a stale base).
 * Proposed once (analysis `stale-repair:1`, decided_by 'repair', with the written-over change's
 * own source and evidence, so it is that decision again): the stage's own planner writes
 * them through its field batches when the stage is On, checked as any change.
 */
import type Database from 'better-sqlite3';

export const STALE_REPAIR_ANALYSIS = 'stale-repair:1';
export const STALE_REPAIR_REASON =
  'Written over by an older decision of another stage: the newer value back?';

export interface StaleWrite {
  libraryId: string;
  calibreId: number;
  uuid: string;
  field: string;
  /** The stale write. */
  batchId: string;
  stage: number;
  changeId: number;
  proposedAt: number;
  proposalOld: unknown;
  proposalNew: unknown;
  /** What Calibre held at that write (the value written over) and who decided it. */
  overwritten: unknown;
  overwrittenStage: number | null;
  overwrittenBatch: string | null;
  overwrittenProposedAt: number | null;
  /** The written-over change's source and evidence: the repair is that decision again. */
  overwrittenSource: string | null;
  overwrittenEvidence: Record<string, unknown> | null;
  /** The value to put back, or null with the reason none is proposed. */
  repair: unknown;
  skip: string | null;
}

type Ids = Record<string, string>;

/** JSON with object keys sorted (identifiers compare as maps). */
function canon(v: unknown): string {
  if (v && typeof v === 'object' && !Array.isArray(v))
    return JSON.stringify(
      Object.fromEntries(
        Object.entries(v as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : 1)),
      ),
    );
  return JSON.stringify(v);
}

const asIds = (v: unknown): Ids =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Ids) : {};

/** The ids the stale write lost: held by the newer value, not as the proposal saw them. */
export function lostIds(newer: unknown, proposalOld: unknown, written: unknown): Ids {
  const n = asIds(newer);
  const o = asIds(proposalOld);
  const w = asIds(written);
  const lost: Ids = {};
  for (const [k, v] of Object.entries(n)) {
    if (w[k] === v) continue;
    // The proposal changed or took off this id as it saw it: its own decision, kept.
    if (o[k] === v) continue;
    lost[k] = v;
  }
  return lost;
}

export function findStaleWrites(db: Database.Database): StaleWrite[] {
  const rows = db
    .prepare(
      `SELECT f.library_id, f.calibre_id, f.calibre_uuid, f.field, f.old_json AS f_old, f.batch_id,
              b.stage, b.created_at AS b_at, p.id AS change_id, p.old_json AS p_old,
              p.new_json AS p_new, p.created_at AS p_at
       FROM field_undo f
       JOIN batches b ON b.id = f.batch_id
       JOIN proposed_changes p ON p.id = f.change_id
       WHERE b.kind = 'apply' AND f.restored_at IS NULL AND f.field <> 'tags'
         AND p.state = 'applied'`,
    )
    .all() as {
    library_id: string;
    calibre_id: number;
    calibre_uuid: string;
    field: string;
    f_old: string;
    batch_id: string;
    stage: number;
    b_at: number;
    change_id: number;
    p_old: string;
    p_new: string;
    p_at: number;
  }[];
  const before = db.prepare(
    `SELECT p.stage, p.batch_id, p.new_json, p.created_at, p.source, p.evidence_json FROM proposed_changes p
       JOIN batches b ON b.id = p.batch_id
     WHERE p.library_id = ? AND p.calibre_uuid = ? AND p.field = ? AND p.state = 'applied'
       AND b.created_at < ? AND p.id <> ?
     ORDER BY b.created_at DESC LIMIT 1`,
  );
  const applied = db.prepare(
    'SELECT batch_id, value_json FROM applied_values WHERE library_id = ? AND calibre_uuid = ? AND field = ?',
  );
  const open = db.prepare(
    `SELECT 1 FROM proposed_changes INDEXED BY proposed_changes_book
     WHERE library_id = ? AND calibre_uuid = ? AND field = ? AND stage = ?
       AND state IN ('proposed', 'queued') AND (analysis_id IS NULL OR analysis_id <> ?)`,
  );
  const yours = db.prepare(
    'SELECT 1 FROM user_fields WHERE library_id = ? AND calibre_uuid = ? AND field = ?',
  );
  const out: StaleWrite[] = [];
  for (const r of rows) {
    const calibreHad = JSON.parse(r.f_old) as unknown;
    const pOld = JSON.parse(r.p_old) as unknown;
    if (canon(calibreHad) === canon(pOld)) continue;
    const w = before.get(r.library_id, r.calibre_uuid, r.field, r.b_at, r.change_id) as
      | {
          stage: number;
          batch_id: string;
          new_json: string;
          created_at: number;
          source: string;
          evidence_json: string;
        }
      | undefined;
    const pNew = JSON.parse(r.p_new) as unknown;
    const s: StaleWrite = {
      libraryId: r.library_id,
      calibreId: r.calibre_id,
      uuid: r.calibre_uuid,
      field: r.field,
      batchId: r.batch_id,
      stage: r.stage,
      changeId: r.change_id,
      proposedAt: r.p_at,
      proposalOld: pOld,
      proposalNew: pNew,
      overwritten: calibreHad,
      overwrittenStage: w?.stage ?? null,
      overwrittenBatch: w?.batch_id ?? null,
      overwrittenProposedAt: w?.created_at ?? null,
      overwrittenSource: w?.source ?? null,
      overwrittenEvidence: w ? (JSON.parse(w.evidence_json) as Record<string, unknown>) : null,
      repair: null,
      skip: null,
    };
    out.push(s);
    // Calibre's value then was a cleanup write of another stage (else: a value from outside).
    if (!w || w.stage === r.stage || canon(JSON.parse(w.new_json)) !== canon(calibreHad)) {
      s.skip = 'not written over a cleanup write of another stage';
      continue;
    }
    // A whole value (title, authors, …): only when the value written over was the newer
    // decision. Store ids are judged id by id whatever the dates (lostIds): an id the stale
    // proposal neither held in its old value nor set was never its decision (jl 3291 and 9698:
    // stage 2 proposed after stage 4 proposed its links, before stage 4 wrote them).
    if (r.field !== 'identifiers' && w.created_at <= r.p_at) {
      s.skip = 'the write is the newer decision';
      continue;
    }
    const now = applied.get(r.library_id, r.calibre_uuid, r.field) as
      | { batch_id: string | null; value_json: string }
      | undefined;
    if (!now || now.batch_id !== r.batch_id || canon(JSON.parse(now.value_json)) !== canon(pNew)) {
      s.skip = 'written again since';
      continue;
    }
    if (yours.get(r.library_id, r.calibre_uuid, r.field)) {
      s.skip = 'the field is yours';
      continue;
    }
    if (r.field === 'cover') {
      // A picture, not a value: listed only.
      s.skip = 'a cover (listed only)';
      continue;
    }
    if (
      r.field !== 'identifiers' &&
      open.get(r.library_id, r.calibre_uuid, r.field, w.stage, STALE_REPAIR_ANALYSIS)
    ) {
      s.skip = 'the stage proposes it again by itself';
      continue;
    }
    if (r.field === 'identifiers') {
      const lost = lostIds(calibreHad, pOld, pNew);
      if (!Object.keys(lost).length) {
        s.skip = 'no id lost';
        continue;
      }
      s.repair = { ...asIds(pNew), ...lost };
    } else {
      s.repair = calibreHad;
    }
  }
  return out;
}

/**
 * Proposes the repairs (once: a write already proposed under STALE_REPAIR_ANALYSIS, in any
 * state, is never proposed again). Returns how many were proposed.
 */
export function proposeStaleRepairs(
  db: Database.Database,
  writes: StaleWrite[],
  now = Date.now(),
): number {
  const had = db.prepare(
    `SELECT 1 FROM proposed_changes WHERE analysis_id = ? AND library_id = ? AND calibre_uuid = ? AND field = ?`,
  );
  const ins = db.prepare(
    `INSERT INTO proposed_changes (stage, library_id, calibre_id, calibre_uuid, field, old_json, new_json, source,
       evidence_json, class, review_reason, state, analysis_id, decided_by, decided_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'proposed', ?, ?, ?, ?, ?)`,
  );
  let n = 0;
  db.transaction(() => {
    for (const s of writes) {
      if (s.repair === null || s.skip || s.overwrittenStage === null) continue;
      if (had.get(STALE_REPAIR_ANALYSIS, s.libraryId, s.uuid, s.field)) continue;
      ins.run(
        s.overwrittenStage,
        s.libraryId,
        s.calibreId,
        s.uuid,
        s.field,
        JSON.stringify(s.proposalNew),
        JSON.stringify(s.repair),
        s.overwrittenSource ?? 'stale-repair',
        JSON.stringify({
          ...(s.overwrittenEvidence ?? {}),
          staleRepair: {
            staleBatch: s.batchId,
            staleChange: s.changeId,
            overwrittenBatch: s.overwrittenBatch,
          },
        }),
        // Lost store ids go back by themselves; a whole value waits for your choice.
        s.field === 'identifiers' ? 'auto' : 'review',
        s.field === 'identifiers' ? null : STALE_REPAIR_REASON,
        STALE_REPAIR_ANALYSIS,
        s.field === 'identifiers' ? 'repair' : null,
        s.field === 'identifiers' ? now : null,
        now,
        now,
      );
      n++;
    }
  })();
  return n;
}
