/**
 * The new light novels the Audience rules can't answer, and what is known of each (the measured
 * setup, docs/design/audience-automatic.md). Reads by index only: a handful of books at a time.
 */
import { canonicalTags } from '../cleanup/stage5/tag-names';
import type Database from 'better-sqlite3';
import { gunzipSync } from 'zlib';
import { onlineFacts, stage5Facts, type OnlineRecord } from '../audience/clues';
import { FEMALE, formatOf, imprintOf, MALE, UNKNOWN, type AudienceBook } from '../audience/rules';
import type { Stage5Evidence } from '../cleanup/stage5/prompt';
import { femaleOnly, searchWords, type LookupBook, type Side } from './booklive';
import type { AudienceEvidence } from './prompt';

/** A daily run's tags are in the reader (its index follows the run) and the rules have run. */
export const AFTER_RUN_MS = 45 * 60_000;

export interface Ready {
  id: string;
  /** The daily run that read it (its report shows the lookup). */
  runId: number | null;
}

export interface NewBook extends LookupBook {
  id: string;
  evidence: AudienceEvidence;
}

interface Row {
  id: string;
  library_id: string;
  uuid: string;
  title: string;
  publisher: string | null;
  series_id: number | null;
  series: string | null;
}

const unzip = (b: unknown): unknown => JSON.parse(gunzipSync(b as Buffer).toString('utf8'));

/** Whether a library's daily run is over, and its tags have reached the reader. */
function runSettled(cleanup: Database.Database, libraryId: string, now: number): boolean {
  const r = cleanup
    .prepare(
      `SELECT MAX(finished_at) AS at,
              EXISTS (SELECT 1 FROM calibre_arrival_runs
                       WHERE state = 'running' AND library_id = @lib) AS running
         FROM calibre_arrival_runs WHERE library_id = @lib`,
    )
    .get({ lib: libraryId }) as { at: number | null; running: 0 | 1 };
  return !r.running && r.at !== null && r.at + AFTER_RUN_MS <= now;
}

/**
 * Books that came at or after `since`, that the rules have no clue for (`noClue`, the Audience's
 * last run), that you haven't set and that were never looked up. `waiting`: how many of them still wait for their daily run.
 */
export function newBooks(
  main: Database.Database,
  cleanup: Database.Database,
  noClue: ReadonlySet<string>,
  since: number,
  now: number,
): { ready: Ready[]; waiting: number } {
  const rows = main
    .prepare(
      `SELECT b.id, b.library_id AS lib, s.calibre_uuid AS uuid
         FROM book_audience a JOIN books b ON b.id = a.book_id
         JOIN book_sources s ON s.book_id = b.id AND s.missing_at IS NULL
                            AND s.calibre_uuid IS NOT NULL
        WHERE a.value = ${UNKNOWN} AND a.auto = ${UNKNOWN} AND a.mine IS NULL
          AND b.created_at >= ? AND COALESCE(b.language, '') NOT LIKE 'en%'
          AND NOT EXISTS (SELECT 1 FROM audience_lookups l WHERE l.book_id = b.id)`,
    )
    .all(since) as { id: string; lib: string; uuid: string }[];
  const tags = main
    .prepare('SELECT t.name FROM book_tags bt JOIN tags t ON t.id = bt.tag_id WHERE bt.book_id = ?')
    .pluck();
  const read = cleanup
    .prepare("SELECT updated_at FROM ai_items WHERE stage = 'calibre5' AND item_key = ?")
    .pluck();
  const runOf = cleanup
    .prepare(
      `SELECT MAX(id) FROM calibre_arrival_runs
        WHERE library_id = ? AND started_at <= ? AND finished_at >= ?`,
    )
    .pluck();
  const settled = new Map<string, boolean>();
  const ready = new Map<string, Ready>();
  const waiting = new Set<string>();
  for (const r of rows) {
    if (!noClue.has(r.id)) continue;
    if (formatOf(canonicalTags(tags.all(r.id) as string[])) !== 'LN') continue;
    if (!settled.has(r.lib)) settled.set(r.lib, runSettled(cleanup, r.lib, now));
    const at = read.get(`${r.lib}:${r.uuid}`) as number | undefined;
    if (settled.get(r.lib) && at !== undefined)
      ready.set(r.id, { id: r.id, runId: (runOf.get(r.lib, at, at) as number | null) ?? null });
    else waiting.add(r.id);
  }
  return { ready: [...ready.values()], waiting: waiting.size };
}

/** A book as the lookup and the models see it; null = it is gone, or its evidence is. */
export function readNewBook(
  main: Database.Database,
  cleanup: Database.Database,
  bookId: string,
): NewBook | null {
  const r = main
    .prepare(
      `SELECT b.id, b.library_id, s.calibre_uuid AS uuid, b.title, b.publisher, b.series_id,
              se.name AS series
         FROM books b JOIN book_sources s ON s.book_id = b.id AND s.missing_at IS NULL
                                         AND s.calibre_uuid IS NOT NULL
         LEFT JOIN series se ON se.id = b.series_id
        WHERE b.id = ? LIMIT 1`,
    )
    .get(bookId) as Row | undefined;
  if (!r) return null;
  const item = cleanup
    .prepare("SELECT evidence FROM ai_items WHERE stage = 'calibre5' AND item_key = ?")
    .pluck()
    .get(`${r.library_id}:${r.uuid}`);
  if (!item) return null;
  const stage5 = unzip(item) as Stage5Evidence;
  const online = cleanup
    .prepare(
      `SELECT data FROM evidence_records
        WHERE library_id = ? AND calibre_uuid = ? AND kind = 'online'`,
    )
    .pluck()
    .get(r.library_id, r.uuid);
  const tagsOf = main
    .prepare('SELECT t.name FROM book_tags bt JOIN tags t ON t.id = bt.tag_id WHERE bt.book_id = ?')
    .pluck();
  const own = canonicalTags(tagsOf.all(bookId) as string[]);
  const tags = new Set(own);
  const others = new Set<Side>();
  if (r.series_id !== null)
    for (const v of main
      .prepare(
        `SELECT b.id, a.value FROM books b LEFT JOIN book_audience a ON a.book_id = b.id
          WHERE b.series_id = ? AND b.id <> ?
            AND EXISTS (SELECT 1 FROM book_sources s WHERE s.book_id = b.id
                          AND s.missing_at IS NULL)`,
      )
      .all(r.series_id, bookId) as { id: string; value: number | null }[]) {
      const t = canonicalTags(tagsOf.all(v.id) as string[]);
      if (formatOf(t) !== 'LN') continue;
      for (const x of t) tags.add(x);
      if (v.value === MALE) others.add('M');
      else if (v.value === FEMALE) others.add('F');
    }
  const authors = main
    .prepare(
      `SELECT a.name FROM book_authors ba JOIN authors a ON a.id = ba.author_id
        WHERE ba.book_id = ? ORDER BY ba.position`,
    )
    .pluck()
    .all(bookId) as string[];
  const book: AudienceBook = {
    id: r.id,
    series: r.series_id === null ? null : `${r.library_id}:${r.series_id}`,
    seriesName: r.series,
    title: r.title,
    publisher: r.publisher,
    english: false,
    tags: own,
    authors,
    bookwalker:
      (main
        .prepare(
          "SELECT value FROM book_identifiers WHERE type = 'bookwalker' AND book_id = ? LIMIT 1",
        )
        .pluck()
        .get(bookId) as string | undefined) ?? null,
    online: online ? onlineFacts(unzip(online) as OnlineRecord) : null,
    stage5: stage5Facts(stage5 as never),
    page: null,
  };
  return {
    id: r.id,
    title: r.title,
    authors,
    q: searchWords(r),
    femaleOnly: femaleOnly(tags),
    others: [...others],
    evidence: {
      stage5,
      series: r.series,
      publisher: r.publisher,
      imprint: imprintOf(book, 'LN', false),
    },
  };
}
