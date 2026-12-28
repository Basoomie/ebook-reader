/** ttsu.db `book_audience`, `audience_facts` and `audience_state` (migration 53). */
import type Database from 'better-sqlite3';
import type { Fact } from './read';
import type { AudienceValue } from './rules';

/** Books' answers saved per transaction (a few ms each). */
const SLICE = 500;

const nextTurn = () => new Promise<void>((r) => setImmediate(r));

export function saveFacts(db: Database.Database, facts: readonly Fact[]): void {
  const put = db.prepare(
    `INSERT INTO audience_facts (kind, key, stamp, data) VALUES (?, ?, ?, ?)
     ON CONFLICT (kind, key) DO UPDATE SET stamp = excluded.stamp, data = excluded.data`,
  );
  db.transaction(() => {
    for (const f of facts) put.run(f.kind, f.key, f.stamp, f.data);
  })();
}

/** A changed automatic answer; null = the book has no audience any more. */
export type Change = [bookId: string, auto: AudienceValue | null];
/** A new volume of a series you set: your answer for the series. */
export type Inherited = [bookId: string, mine: AudienceValue, at: number];

export async function saveAnswers(
  db: Database.Database,
  changes: readonly Change[],
  inherited: readonly Inherited[],
): Promise<void> {
  // A book deleted since the run read it is skipped.
  const put = db.prepare(
    `INSERT INTO book_audience (book_id, auto) SELECT id, ? FROM books WHERE id = ?
     ON CONFLICT (book_id) DO UPDATE SET auto = excluded.auto`,
  );
  const mine = db.prepare(
    `UPDATE book_audience SET mine = ?, mine_series = 1, mine_at = ?
      WHERE book_id = ? AND mine IS NULL`,
  );
  const slices = async <T>(rows: readonly T[], write: (row: T) => void) => {
    for (let i = 0; i < rows.length; i += SLICE) {
      db.transaction(() => rows.slice(i, i + SLICE).forEach(write))();
      await nextTurn();
    }
  };
  await slices(changes, ([id, auto]) => put.run(auto, id));
  await slices(inherited, ([id, v, at]) => mine.run(v, at, id));
}

/**
 * Whether the Audience filter has something to show: a run is done and it read store pages.
 * Before that every light novel would count as "not known".
 */
export function audienceKnown(db: Database.Database): boolean {
  return (
    db
      .prepare(`SELECT 1 FROM audience_state WHERE EXISTS (SELECT 1 FROM audience_facts LIMIT 1)`)
      .get() !== undefined
  );
}

export function noteDone(db: Database.Database, rules: number, at: number): void {
  db.prepare(
    `INSERT INTO audience_state (id, rules, done_at) VALUES (1, ?, ?)
     ON CONFLICT (id) DO UPDATE SET rules = excluded.rules, done_at = excluded.done_at`,
  ).run(rules, at);
}
