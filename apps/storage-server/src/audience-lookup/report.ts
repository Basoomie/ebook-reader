/** What the lookup did for a daily run's new light novels, for that run's report on /cleanup. */
import type Database from 'better-sqlite3';
import { AUDIENCE_SPEC } from './prompt';
import type { LookupRow } from './service';

export interface AudienceReport {
  books: {
    bookId: string;
    title: string;
    /** Its Calibre book, for the cover. */
    libraryId: string;
    calibreId: number | null;
    /** Still being looked up. */
    waiting: boolean;
    /** Filled (or, in Preview, what On would fill): M = male readers, F = female. */
    value: 'M' | 'F' | null;
    /** Its answer is in the library. */
    saved: boolean;
    /** Why it stays not known, or what is still awaited. */
    why: string;
  }[];
  filled: number;
  preview: number;
  notKnown: number;
  waiting: number;
  costUsd: number;
}

const WHY: Record<string, string> = {
  'no author on record': 'no author on record, so it can’t be looked up safely',
  'no results': 'BookLive doesn’t have it',
  'other books only': 'BookLive doesn’t have it',
  'found, not as light novel': 'BookLive doesn’t list it as a light novel for men or women',
  'two answers': 'BookLive lists it for both men and women',
  'men, but only a female lead': 'BookLive says men, but its only lead is a woman',
  'a volume says otherwise': 'another volume of its series has the other answer',
  'a model says otherwise': 'an AI model disagrees with BookLive',
  'a model is not sure': 'an AI model is not sure',
  'a model gave no answer': 'an AI model gave no usable answer',
  'it has an answer by now': 'it got an answer another way meanwhile',
  'all three agree': 'BookLive and both AI models agree',
};

/** null: the run had no light novel to look up. */
export function audienceOfRun(
  main: Database.Database,
  cleanup: Database.Database,
  runId: number,
): AudienceReport | null {
  const rows = main
    .prepare(
      `SELECT l.*, b.title, b.library_id,
              (SELECT s.calibre_id FROM book_sources s
                WHERE s.book_id = b.id AND s.missing_at IS NULL AND s.calibre_id IS NOT NULL
                LIMIT 1) AS calibre_id
         FROM audience_lookups l JOIN books b ON b.id = l.book_id
        WHERE l.run_id = ? ORDER BY b.title`,
    )
    .all(runId) as (LookupRow & {
    title: string;
    library_id: string;
    calibre_id: number | null;
  })[];
  if (!rows.length) return null;
  const cost = cleanup
    .prepare(`SELECT COALESCE(SUM(cost_usd), 0) FROM ai_requests WHERE stage = ? AND item_key = ?`)
    .pluck();
  const books = rows.map((r) => ({
    bookId: r.book_id,
    title: r.title,
    libraryId: r.library_id,
    calibreId: r.calibre_id,
    waiting: r.state !== 'done',
    value: r.state === 'done' ? r.value : null,
    saved: r.saved_at !== null,
    why:
      r.state === 'search'
        ? 'waiting for BookLive'
        : r.state === 'ask'
          ? 'waiting for the AI models'
          : (WHY[r.why ?? ''] ?? r.why ?? ''),
  }));
  const done = (r: (typeof rows)[number]) => r.state === 'done';
  return {
    books,
    filled: books.filter((b) => b.saved).length,
    preview: books.filter((b) => b.value && !b.saved).length,
    notKnown: rows.filter((r) => done(r) && !r.value).length,
    waiting: rows.filter((r) => !done(r)).length,
    costUsd: rows.reduce((n, r) => n + (cost.get(AUDIENCE_SPEC.stage, r.book_id) as number), 0),
  };
}
