/**
 * One pipeline P1 (the user's plan, 2026-12-13): a new book's ISBN is checked against its own
 * record before the daily run writes it.
 *
 * Stage 4 never adds an ISBN whose openBD record is another volume of the book's series or the
 * other kind of edition (`Stage4Analysis.refusesId`), but only where openBD was already asked
 * about that ISBN: the whole-library card "Ids of another volume" asks, stage 4 never did, so a
 * new book's ISBN was written unchecked. Before a run's stage-4 write, the ISBNs its open
 * changes would add are asked (one POST per 1,000), and a change whose ISBN the guard now refuses
 * is made again from the same stored answers: the ISBN (and what was found by it) is left out,
 * the rest of the change and its class stay.
 *
 * An ISBN openBD never answers is not held here: the run's `ids` step (the card's own daily pass,
 * with its own retries) judges it once it is written.
 */
import type Database from 'better-sqlite3';
import { getSettings } from '../settings';
import { absorbOpenbd, openbdRead, openbdRequest } from '../wrong-volume/openbd';
import { OPENBD_BATCH } from '../wrong-volume/rules';
import type { Stage4Analysis, Stage4Progress } from './analysis';
import type { FetchQueue } from './queue';

export interface ArrivalIsbnState {
  /** The openBD requests made for this run (absent: not asked yet). */
  requests?: number[];
  tries?: number;
  /** ISBNs asked, changes made again without their ISBN, ISBNs openBD never answered. */
  asked?: number;
  refused?: number;
  unanswered?: number;
  done?: boolean;
}

/** The daily run's own requests go before the cards' whole-library ones (-3, -4). */
const PRIORITY = 0;
const TRIES = 3;
const RETRY_MS = 10 * 60_000;

interface Row {
  id: number;
  u: string;
  old_json: string | null;
  new_json: string | null;
}

const isbn13 = (v: unknown): string | null =>
  typeof v === 'string' && /^97[89]\d{10}$/.test(v) ? v : null;

/** The run's open identifiers changes that would add an ISBN, with that ISBN. */
function adding(db: Database.Database, view: Stage4Progress): (Row & { isbn: string })[] {
  const rows = db
    .prepare(
      `SELECT id, calibre_uuid AS u, old_json, new_json FROM proposed_changes
       WHERE stage = 4 AND library_id = ? AND analysis_id = ? AND field = 'identifiers'
         AND state = 'proposed' AND batch_id IS NULL`,
    )
    .all(view.libraryId, view.analysisId) as Row[];
  const out: (Row & { isbn: string })[] = [];
  for (const r of rows) {
    const o = (JSON.parse(r.old_json ?? 'null') ?? {}) as Record<string, string>;
    const n = (JSON.parse(r.new_json ?? 'null') ?? {}) as Record<string, string>;
    const isbn = isbn13(n.isbn);
    if (isbn && o.isbn !== n.isbn) out.push({ ...r, isbn });
  }
  return out;
}

/**
 * One step; 'wait' while openBD's answers are out, 'done' when every ISBN the run would add was
 * judged with its record (or openBD gave none after its retries).
 */
export function checkArrivalIsbns(
  deps: { db: Database.Database; queue: FetchQueue; analysis: Stage4Analysis },
  view: Stage4Progress,
  state: ArrivalIsbnState,
  now = Date.now(),
): 'done' | 'wait' {
  if (state.done) return 'done';
  const { db, queue, analysis } = deps;
  const rows = adding(db, view);
  if (!state.requests) {
    const ask = [...new Set(rows.map((r) => r.isbn).filter((i) => !openbdRead(db, i)))].sort();
    state.asked = ask.length;
    state.requests = [];
    for (let i = 0; i < ask.length; i += OPENBD_BATCH)
      state.requests.push(
        queue.enqueue(openbdRequest(ask.slice(i, i + OPENBD_BATCH), PRIORITY), null).id,
      );
  }
  let waiting = false;
  for (const id of state.requests) {
    const r = db.prepare('SELECT state FROM fetch_requests WHERE id = ?').get(id) as
      | { state: string }
      | undefined;
    if (!r) continue;
    if (r.state === 'done') absorbOpenbd(db, queue, id);
    else if (r.state === 'failed' || r.state === 'gone') {
      // Refused: put back in line a few times; after that the run's ids step judges the ISBN.
      if ((state.tries ?? 0) < TRIES) {
        state.tries = (state.tries ?? 0) + 1;
        queue.requeue(id, PRIORITY, now, now + RETRY_MS);
        waiting = true;
      }
    } else waiting = true;
  }
  if (waiting) return 'wait';
  analysis.loadSnapshot(view.libraryId);
  const settings = getSettings(db);
  let refused = 0;
  let unanswered = 0;
  for (const r of rows) {
    if (!openbdRead(db, r.isbn)) {
      unanswered++;
      continue;
    }
    const book = analysis.snapshotBook(view.libraryId, r.u);
    if (!book || !analysis.refusesId(view.libraryId, book)('isbn', r.isbn)) continue;
    // Made again from the same stored answers: only the guard's answer changed.
    const fresh = analysis
      .proposalsFor(view, r.u, settings)
      ?.proposals.find((x) => x.field === 'identifiers');
    const still = fresh ? (fresh.new as Record<string, string> | null)?.isbn === r.isbn : false;
    db.transaction(() => {
      if (fresh && !still)
        db.prepare(
          `UPDATE proposed_changes SET new_json = ?, updated_at = ?
           WHERE id = ? AND state = 'proposed' AND batch_id IS NULL`,
        ).run(JSON.stringify(fresh.new ?? null), now, r.id);
      else if (!fresh)
        db.prepare(
          `DELETE FROM proposed_changes WHERE id = ? AND state = 'proposed' AND batch_id IS NULL`,
        ).run(r.id);
      else
        // The rules still give the ISBN the guard refuses: never written by itself.
        db.prepare(
          `UPDATE proposed_changes SET class = 'review',
             review_reason = 'Its ISBN’s own record (openBD) is another volume or kind of edition',
             updated_at = ?
           WHERE id = ? AND state = 'proposed' AND batch_id IS NULL`,
        ).run(now, r.id);
    })();
    refused++;
  }
  state.refused = refused;
  state.unanswered = unanswered;
  state.done = true;
  return 'done';
}
