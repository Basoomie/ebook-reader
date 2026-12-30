/**
 * Copies you decide (the user, 2026-12-30): a new file with the same text as a book you have,
 * where each is better at something, is asked about (keep yours, use the new one, keep both), and
 * two editions (other illustrations, vertical against horizontal) are two books. Pure database
 * work on the arrivals tables: nothing here writes to Calibre or a file.
 */
import type Database from 'better-sqlite3';
import { EDITION_REASON, editionOf } from '../stage3-rules';
import type { MeasuredPair } from './compare';

export type BookChoice = 'keep_library' | 'add_new' | 'keep_both';

/**
 * A better copy with all the text takes the older one's place even when you read or collected the
 * older one: your progress and collections move to it (the user, 2026-12-30).
 */
export function progressMoves(cls: unknown): boolean {
  return cls === 'duplicate' || cls === 'superset';
}

/** Each copy is better somewhere: the verdict you are asked about (undefined: nothing to ask). */
export function askVerdict(verdicts: MeasuredPair[], id: number): MeasuredPair | undefined {
  return verdicts.find(
    (v) =>
      (v.cls === 'duplicate' || v.cls === 'superset') &&
      v.keep === null &&
      !editionOf(v.best) &&
      v.otherKey > -id,
  );
}

export function askDetail(v: MeasuredPair): string {
  const why = v.best?.reason ? `: ${v.best.reason}` : '';
  return v.otherKey > 0
    ? `The same text as Calibre book ${v.otherKey}, and you decide which to keep${why}`
    : `The same text as ${-v.otherKey} in this run, and you decide which to keep${why}`;
}

/** The comparison kept with a review and with a better copy. */
export function pairOf(v: MeasuredPair) {
  return {
    aInB: v.aInB,
    bInA: v.bInA,
    cls: v.cls,
    rule: v.rule,
    reason: v.best?.reason ?? v.reason,
    best: v.best,
    ...(v.basis ? { basis: v.basis } : {}),
  };
}

export function addCopyReview(
  db: Database.Database,
  o: {
    runId: number;
    fileId: number;
    calibreId: number | null;
    uuid: string | null;
    detail: Record<string, unknown>;
  },
): void {
  db.prepare(
    `INSERT INTO calibre_arrival_reviews (review_key, kind, file_id, calibre_id, calibre_uuid, detail_json, run_id, created_at)
     VALUES (?, 'better_copy', ?, ?, ?, ?, ?, ?) ON CONFLICT(review_key) DO NOTHING`,
  ).run(
    `better:${o.fileId}:${o.uuid ?? 'run'}`,
    o.fileId,
    o.calibreId,
    o.uuid,
    // The verdicts asked about have the new file on side a (see question-groups.ts).
    JSON.stringify({ ...o.detail, newIsA: true }),
    o.runId,
    Date.now(),
  );
}

interface ReviewRow {
  id: number;
  kind: string;
  file_id: number | null;
  calibre_id: number | null;
  calibre_uuid: string | null;
  detail_json: string | null;
}

interface FileRow {
  outcome: string;
  facts_json: string | null;
}

/**
 * Carries out your choice about a new file that is not yet in Calibre: the next run adds it (and,
 * for "use the new copy", then removes the old one) or leaves it out. 'clear' asks again. Returns
 * false when the item is not about such a file (two books already in Calibre), and throws when the
 * file is in Calibre already.
 */
export function chooseForFile(
  db: Database.Database,
  review: ReviewRow,
  choice: BookChoice | 'clear',
): boolean {
  if (review.file_id === null) return false;
  const file = db
    .prepare('SELECT outcome, facts_json FROM calibre_arrival_files WHERE id = ?')
    .get(review.file_id) as FileRow | undefined;
  if (!file) return false;
  const facts = JSON.parse(file.facts_json ?? '{}') as Record<string, unknown>;
  if (facts.addedAs || file.outcome === 'added') return false;
  const detail = JSON.parse(review.detail_json ?? '{}') as { pair?: Record<string, unknown> };
  delete facts.chosen;
  delete facts.better;
  let outcome = 'better_review';
  let text = 'You decide which to keep';
  let calibreId = review.calibre_id;
  let uuid = review.calibre_uuid;
  if (choice === 'keep_library') {
    outcome = 'duplicate';
    text = 'You chose to keep your copy';
  } else if (choice === 'keep_both') {
    outcome = 'new';
    text = 'You chose to keep both';
    facts.chosen = choice;
    calibreId = null;
    uuid = null;
  } else if (choice === 'add_new') {
    // With no library book to replace (two new files), the new one is added.
    outcome = review.calibre_id === null ? 'new' : 'better';
    text = 'You chose the new copy';
    facts.chosen = choice;
    if (review.calibre_id !== null) facts.better = detail.pair ?? {};
  }
  // Two new files of one book: "use the new copy" leaves the other one out.
  const partner = (detail as { partnerFileId?: number }).partnerFileId;
  if (partner !== undefined)
    db.prepare(
      `UPDATE calibre_arrival_files SET outcome = ?, detail = ?, decided_at = ?
       WHERE id = ? AND outcome IN ('new', 'duplicate') AND json_extract(facts_json, '$.addedAs') IS NULL`,
    ).run(
      choice === 'add_new' ? 'duplicate' : 'new',
      choice === 'add_new' ? 'You chose the other new copy' : null,
      Date.now(),
      partner,
    );
  db.prepare(
    `UPDATE calibre_arrival_files SET outcome = ?, detail = ?, calibre_id = ?, calibre_uuid = ?,
       facts_json = ?, decided_at = ? WHERE id = ?`,
  ).run(outcome, text, calibreId, uuid, JSON.stringify(facts), Date.now(), review.file_id);
  return true;
}

/** How many skipped files one plan step looks at again. */
export const REASK_PAGE = 500;

/**
 * One page of `reopenSkipped` for a library, its place kept in the database: each skipped file is
 * looked at once, ever, and the server is never held for more than a page. True when all are done.
 */
export function reopenSkippedStep(
  db: Database.Database,
  o: Omit<Parameters<typeof reopenSkipped>[1], 'cursor'> & { libraryId: string },
): { done: boolean; asked: number; added: number } {
  const kept = db
    .prepare('SELECT cursor, done_at FROM calibre_arrival_reask WHERE library_id = ?')
    .get(o.libraryId) as { cursor: number; done_at: number | null } | undefined;
  // Without the library's books or folders nothing can be judged: looked at again next run.
  if (kept?.done_at || !o.books || !o.pairKeys.length) return { done: true, asked: 0, added: 0 };
  if (!kept) releaseHeld(db, { runId: o.runId, pairKeys: o.pairKeys, books: o.books });
  const r = reopenSkipped(db, { ...o, cursor: kept?.cursor ?? 0 });
  db.prepare(
    `INSERT INTO calibre_arrival_reask (library_id, cursor, done_at) VALUES (?, ?, ?)
     ON CONFLICT(library_id) DO UPDATE SET cursor = excluded.cursor, done_at = excluded.done_at`,
  ).run(o.libraryId, r.cursor ?? 0, r.cursor === null ? Date.now() : null);
  return { done: r.cursor === null, asked: r.asked, added: r.added };
}

/**
 * The better copies held before because you had read or collected the older one (the user,
 * 2026-12-30: they replace it by themselves, your progress moves): this run adds them and then
 * removes the older copy. One whose older book is gone or changed stays as it was. Returns how many.
 */
export function releaseHeld(
  db: Database.Database,
  o: { runId: number; pairKeys: string[]; books: Map<number, { uuid: string }> },
): number {
  const rows = db
    .prepare(
      `SELECT r.id AS review, r.calibre_id, r.calibre_uuid, r.detail_json, f.id AS file, f.facts_json
       FROM calibre_arrival_reviews r JOIN calibre_arrival_files f ON f.id = r.file_id
       WHERE r.kind = 'better_copy' AND r.applied_at IS NULL AND r.decision IS NULL
         AND f.outcome = 'better_review' AND f.gone_at IS NULL
         AND f.detail LIKE 'Better than Calibre book %, which has your reading data'
         AND f.pair_key IN (${o.pairKeys.map(() => '?').join(', ')})`,
    )
    .all(...o.pairKeys) as {
    review: number;
    calibre_id: number;
    calibre_uuid: string;
    detail_json: string;
    file: number;
    facts_json: string | null;
  }[];
  let released = 0;
  db.transaction(() => {
    for (const r of rows) {
      const pair = (JSON.parse(r.detail_json) as { pair?: { cls?: string } }).pair;
      if (!pair || !progressMoves(pair.cls)) continue;
      if (o.books.get(r.calibre_id)?.uuid !== r.calibre_uuid) continue;
      const facts = JSON.parse(r.facts_json ?? '{}') as Record<string, unknown>;
      db.prepare(
        `UPDATE calibre_arrival_files SET outcome = 'better', detail = ?, facts_json = ?,
           decided_at = ?, run_id = ? WHERE id = ?`,
      ).run(
        `Better than Calibre book ${r.calibre_id}; added, then the older copy is removed and your progress moves to it`,
        JSON.stringify({ ...facts, better: pair }),
        Date.now(),
        o.runId,
        r.file,
      );
      db.prepare('DELETE FROM calibre_arrival_reviews WHERE id = ?').run(r.review);
      released++;
    }
  })();
  return released;
}

/**
 * The files skipped before these rules (the user, 2026-12-30: they join your list; other editions
 * are added): a "same text, neither better" skip becomes a question (also one still waiting to be
 * added), an edition becomes new. A file another copy beat stays skipped. One page after `cursor` of the run's folders; returns the
 * next cursor, or null when done.
 */
export function reopenSkipped(
  db: Database.Database,
  o: {
    runId: number;
    pairKeys: string[];
    cursor: number;
    books: Map<number, { uuid: string; title: string | null }> | null;
  },
): { cursor: number | null; asked: number; added: number } {
  const out = { cursor: null as number | null, asked: 0, added: 0 };
  if (!o.pairKeys.length || !o.books) return out;
  const books = o.books;
  const rows = db
    .prepare(
      `SELECT id, outcome, calibre_id, facts_json FROM calibre_arrival_files INDEXED BY calibre_arrival_files_outcome
       WHERE outcome IN ('duplicate', 'new') AND gone_at IS NULL AND id > ?
         AND pair_key IN (${o.pairKeys.map(() => '?').join(', ')})
       ORDER BY id LIMIT ${REASK_PAGE}`,
    )
    .all(o.cursor, ...o.pairKeys) as {
    id: number;
    outcome: string;
    calibre_id: number | null;
    facts_json: string | null;
  }[];
  const set = db.prepare(
    `UPDATE calibre_arrival_files SET outcome = ?, detail = ?, calibre_id = ?, calibre_uuid = ?,
       decided_at = ?, run_id = ? WHERE id = ? AND outcome IN ('duplicate', 'new')`,
  );
  db.transaction(() => {
    for (const r of rows) {
      const facts = JSON.parse(r.facts_json ?? '{}') as {
        verdicts?: MeasuredPair[];
        chosen?: string;
      };
      const verdicts = facts.verdicts ?? [];
      // Your own choices, and a file a better or equal copy beat, stay as they are.
      if (facts.chosen || verdicts.some((v) => v.keep === 'other')) continue;
      const same = verdicts.filter(
        (v) => (v.cls === 'duplicate' || v.cls === 'superset') && v.keep === null,
      );
      if (!same.length) continue;
      const ask = askVerdict(verdicts, r.id);
      if (!ask) {
        const edition = same.every((v) => editionOf(v.best)) && editionOf(same[0].best);
        // One already waiting to be added stays as it is.
        if (!edition || r.outcome === 'new') continue;
        set.run('new', EDITION_REASON[edition], null, null, Date.now(), o.runId, r.id);
        out.added++;
        continue;
      }
      const book = ask.otherKey > 0 ? books.get(ask.otherKey) : undefined;
      // The book it was compared with is gone from Calibre: left as it was.
      if (ask.otherKey > 0 && !book) continue;
      const calibreId = book ? ask.otherKey : null;
      set.run(
        'better_review',
        askDetail(ask),
        calibreId,
        book?.uuid ?? null,
        Date.now(),
        o.runId,
        r.id,
      );
      addCopyReview(db, {
        runId: o.runId,
        fileId: r.id,
        calibreId,
        uuid: book?.uuid ?? null,
        detail: {
          pair: pairOf(ask),
          title: book?.title ?? null,
          ...(book ? {} : { partnerFileId: -ask.otherKey }),
        },
      });
      out.asked++;
    }
  })();
  out.cursor = rows.length === REASK_PAGE ? rows[rows.length - 1].id : null;
  return out;
}

export interface LibraryChoice {
  reviewId: number;
  choice: BookChoice;
  /** The older and the newer of the two books, both in Calibre. */
  oldId: number;
  oldUuid: string;
  newId: number | null;
  newUuid: string | null;
  pair: Record<string, unknown>;
}

/** Your choices about two books both in Calibre that no run has carried out yet. */
export function libraryChoices(db: Database.Database): LibraryChoice[] {
  const rows = db
    .prepare(
      `SELECT r.id, r.decision, r.calibre_id, r.calibre_uuid, r.detail_json, f.facts_json
       FROM calibre_arrival_reviews r LEFT JOIN calibre_arrival_files f ON f.id = r.file_id
       WHERE r.kind = 'better_copy' AND r.applied_at IS NULL
         AND r.decision IN ('keep_library', 'add_new', 'keep_both')`,
    )
    .all() as {
    id: number;
    decision: BookChoice;
    calibre_id: number | null;
    calibre_uuid: string | null;
    detail_json: string | null;
    facts_json: string | null;
  }[];
  const out: LibraryChoice[] = [];
  for (const r of rows) {
    const detail = JSON.parse(r.detail_json ?? '{}') as {
      pair?: Record<string, unknown>;
      newId?: number;
      newUuid?: string;
    };
    const added = (
      JSON.parse(r.facts_json ?? '{}') as { addedAs?: { calibreId: number; uuid?: string } }
    ).addedAs;
    const newId = added?.calibreId ?? detail.newId ?? null;
    if (r.calibre_id === null || !r.calibre_uuid || newId === null) continue;
    out.push({
      reviewId: r.id,
      choice: r.decision,
      oldId: r.calibre_id,
      oldUuid: r.calibre_uuid,
      newId,
      newUuid: added?.uuid ?? detail.newUuid ?? null,
      pair: detail.pair ?? {},
    });
  }
  return out;
}
