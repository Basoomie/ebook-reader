/**
 * What /cleanup shows of the new arrivals (WP20g): the card's status (mode, schedule, each source
 * folder's first run, the run's phase with its bar and time left), the folded lists (paged, every
 * count from an index), and the "Not imported" list as CSV.
 */
import { countGroups, questionGroup } from './question-groups';
import { runCopies } from './reasons';
import type Database from 'better-sqlite3';
import { arrivalPairCounts } from '../proposal-counts';
import { getSettings } from '../settings';
import {
  COMPARE_STAGES,
  RUN_PHASES,
  paceKey,
  type CompareStage,
  type BookArrivals,
  type RunPhase,
  type RunProgress,
  type RunReport,
} from './run';
import { found, hasWords, inFound, listDb, searching, whenSearching } from '../list-search';

export const LIST_OUTCOMES: Record<string, string[]> = {
  new: ['new', 'better'],
  added: ['added', 'better'],
  identical: ['identical'],
  duplicate: ['duplicate'],
  better: ['better', 'better_review'],
  not_imported: ['not_imported', 'unreadable'],
  too_long: ['too_long'],
  waiting: ['waiting', 'downloading'],
  removed: ['removed_by_you', 'undone'],
  failed: ['failed'],
};

/**
 * A better copy keeps the outcome 'better' once added (the removal step reads it) and records the
 * book it became in `$.addedAs`: it is added, not still to add (2026-11-28: the card said "1,057 to
 * be added at the next run" for run 7's better copies, all in Calibre since).
 */
const ADDED_AS = `json_extract(facts_json, '$.addedAs') IS NOT NULL`;
/** Manga part C: a converted book held for you (not identified, a saved page) is not to add. */
const NOT_HELD = `json_extract(facts_json, '$.held') IS NULL`;
const LIST_WHERE: Record<string, string> = {
  new: ` AND NOT (outcome = 'better' AND ${ADDED_AS}) AND ${NOT_HELD}`,
  added: ` AND (outcome = 'added' OR ${ADDED_AS})`,
};

export interface Bar {
  phase: RunPhase;
  index: number;
  phases: number;
  done: number;
  total: number;
  bytesDone: number | null;
  bytesTotal: number | null;
  secondsLeft: number | null;
  /**
   * The compare step's part (it runs six in turn, each counted from its start), so the card says
   * which one the count and the time left are for (WP20g, 2026-11-24: the bar went from 60 % to
   * 2 % when the reading part ended and the measuring began, which looked like a restart).
   */
  part: { index: number; count: number; stage: CompareStage | string } | null;
}

/** The running phase's bar and its time left (from what this phase measured since it started). */
export function runBar(p: RunProgress, now = Date.now()): Bar {
  const c = p.counts[p.phase] ?? { done: 0, total: 0 };
  // The compare phase's stages each count on their own: the pace from the stage's start.
  // Other phases in parts (stage 1, the AI step): the same, from the part's start.
  const sub =
    p.phase === 'compare' && p.cmp
      ? { ...p.cmp, index: COMPARE_STAGES.indexOf(p.cmp.stage), count: COMPARE_STAGES.length }
      : p.part
        ? { ...p.part, stage: p.part.name }
        : null;
  const elapsed = now - (sub ? sub.startedAt : p.phaseStartedAt);
  const byBytes = c.bytesTotal !== undefined && c.bytesTotal > 0;
  const done = byBytes ? (c.bytesDone ?? 0) : c.done;
  const total = byBytes ? c.bytesTotal! : c.total;
  const fresh = done - (sub ? sub.startDone : 0);
  let rate = fresh > 0 && elapsed > 0 ? fresh / elapsed : 0;
  // The pace over the last hour once there are 10 minutes of it: a step whose books differ
  // (saved answers first, then the slow sites) slows down, and its average since the start
  // says too little time left.
  const marks = p.pace?.key === paceKey(p) ? p.pace.marks : [];
  if (marks.length >= 2 && now - marks[0][0] >= 10 * 60_000) {
    const [t0, d0] = marks[0];
    rate = done > d0 ? (done - d0) / (now - t0) : 0;
  }
  return {
    phase: p.phase,
    index: RUN_PHASES.indexOf(p.phase),
    phases: RUN_PHASES.length - 1,
    done: c.done,
    total: c.total,
    bytesDone: byBytes ? (c.bytesDone ?? 0) : null,
    bytesTotal: byBytes ? c.bytesTotal! : null,
    secondsLeft:
      p.waitingSince === undefined && rate > 0 && total > done
        ? Math.round((total - done) / rate / 1000)
        : null,
    part: sub ? { index: sub.index, count: sub.count, stage: sub.stage } : null,
  };
}

export function arrivalsStatus(
  a: BookArrivals,
  db: Database.Database,
  libraryId: string | null = null,
  now = Date.now(),
) {
  // Manga part B: one library's arrivals (its mode, pairs, run and last run); a run of another
  // library is named so the card can say this library's run waits for it.
  const lib = libraryId ?? a.libraries()[0] ?? '';
  const s = a.state(lib);
  const settings = getSettings(db);
  const current = a.currentRun();
  const run = current && a.runLibrary(current) === lib ? current : null;
  const otherRun = current && !run ? { id: current.id, libraryId: a.runLibrary(current) } : null;
  const last = db
    .prepare(
      `SELECT id, trigger, mode, state, started_at, finished_at, report_json, error FROM calibre_arrival_runs
       INDEXED BY calibre_arrival_runs_library
       WHERE library_id = ? AND state <> 'running' ORDER BY id DESC LIMIT 1`,
    )
    .get(lib) as
    | {
        id: number;
        trigger: string;
        mode: string;
        state: string;
        started_at: number;
        finished_at: number | null;
        report_json: string | null;
        error: string | null;
      }
    | undefined;
  const pairs = settings.arrivals.pairs
    .filter((pr) => pr.libraryId === lib)
    .map((pr) => {
      const key = `${pr.id}|${pr.source}`;
      const row = db.prepare('SELECT * FROM calibre_arrival_pairs WHERE pair_key = ?').get(key) as
        | { first_run_id: number | null; first_done_at: number | null }
        | undefined;
      // The counts the triggers of cleanup.db 49 keep (the same as counting the pair's files with
      // LIST_WHERE: 2026-11-30, counted on every poll they held the server up to 1.7 s).
      const c = arrivalPairCounts(db, key);
      // Manga part C: converted books held for you, or not identified yet, are never added (the
      // plan leaves them out), nor any while the folder's conversion is off; the trigger-kept counts don't know them. Through the unit index:
      // the converted books only, never the pair's other files.
      const notAddable = (
        db
          .prepare(
            `SELECT COUNT(*) AS n FROM calibre_arrival_files INDEXED BY calibre_arrival_files_unit
             WHERE unit_id IS NOT NULL AND pair_key = ? AND gone_at IS NULL
               AND outcome IN ('new', 'better') AND json_extract(facts_json, '$.compared') IS NOT NULL
               AND NOT (outcome = 'better' AND json_extract(facts_json, '$.addedAs') IS NOT NULL)
               AND (? = 0 OR json_extract(facts_json, '$.held') IS NOT NULL
                 OR json_extract(facts_json, '$.identified') IS NULL)`,
          )
          .get(key, pr.convert ? 1 : 0) as { n: number }
      ).n;
      return {
        key,
        id: pr.id,
        source: pr.source,
        libraryId: pr.libraryId,
        firstRunId: row?.first_run_id ?? null,
        // Done once every file was looked at; runs that start after it add when On.
        firstDoneAt: row?.first_done_at ?? null,
        // Compared books only (a stopped run can leave new books not compared yet).
        wouldAdd: Math.max(0, c.wouldAdd - notAddable),
        added: c.added,
        // Books and archives not looked at yet (waiting to settle): a first run is done without any.
        waiting: c.waiting,
        // Manga part D1: the folder's files not imported now, whichever run found them (the
        // "Not imported" list's count; a run's report counts only what that run decided).
        notImported: c.notImported,
        settleMinutes: settings.arrivals.settleMinutes,
        // Manga part C: the folder's picture books (converted on import when switched on).
        convert: pr.convert === true,
        pictures: pr.convert ? pictureCounts(db, key) : null,
      };
    });
  const reviews = (
    db
      .prepare(
        `SELECT COUNT(*) AS n FROM calibre_arrival_reviews INDEXED BY calibre_arrival_reviews_open
         WHERE decision IS NULL AND (run_id IS NULL OR run_id IN
           (SELECT id FROM calibre_arrival_runs WHERE library_id = ?))`,
      )
      .get(lib) as { n: number }
  ).n;
  return {
    mode: s.mode,
    pause: s.pause_reason
      ? { reason: s.pause_reason, detail: s.pause_detail, at: s.paused_at }
      : null,
    nextRunAt: a.nextRunAt(lib, now),
    libraryId: lib,
    otherRun,
    timeZone: settings.arrivals.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone,
    importProblem: a.importProblem(),
    design: settings.ai.booksArrivalsDesign,
    pairs,
    reviews,
    run: run
      ? {
          id: run.id,
          trigger: run.trigger,
          mode: run.mode,
          phase: run.p.phase,
          startedAt: run.started_at,
          waiting: run.p.waiting,
          bar: runBar(run.p, now),
          scope: { import: run.p.scope.import.length, hand: run.p.scope.hand.length },
          cost: run.p.cost,
          jGate: run.p.jGate,
          times: run.p.times,
        }
      : null,
    last: last
      ? {
          id: last.id,
          trigger: last.trigger,
          mode: last.mode,
          state: last.state,
          startedAt: last.started_at,
          finishedAt: last.finished_at,
          error: last.error,
          report: last.report_json ? (JSON.parse(last.report_json) as RunReport) : null,
        }
      : null,
  };
}

/** The lists that can be asked for one run's own rows (`run`): the file lists and the questions. */
export const RUN_LISTS = [...Object.keys(LIST_OUTCOMES), 'reviews'];

// What the search box finds in these lists: the book a file is or matches, or the file itself.
const FILE_TITLE = "json_extract(facts_json, '$.title')";
const ofFile = () => found.bookOrText(['calibre_uuid'], ['rel_path', FILE_TITLE]);
const REVIEW_FILES = `LEFT JOIN calibre_arrival_files f ON f.id = r.file_id
         LEFT JOIN calibre_arrival_units u ON u.id = r.unit_id`;
const ofReview = () =>
  found.bookOrText(
    ['r.calibre_uuid', 'f.calibre_uuid'],
    ['f.rel_path', 'u.rel_path', "json_extract(f.facts_json, '$.title')"],
  );
const ofUnit = () =>
  found.bookOrText(
    ['f.calibre_uuid'],
    [
      'u.rel_path',
      "json_extract(f.facts_json, '$.title')",
      "json_extract(u.meta_json, '$.titleHint')",
    ],
  );
/** A batch of added books: one of its files is found. */
const ofBatch = () =>
  whenSearching(
    ` AND b.id IN (SELECT i.batch_id FROM calibre_arrival_batch_items i
        JOIN calibre_arrival_files f ON f.id = i.file_id
        WHERE ${inFound('i.calibre_uuid')} OR ${inFound('f.calibre_uuid')}
          OR ${hasWords(['f.rel_path', "json_extract(f.facts_json, '$.title')"])})`,
  );

/**
 * One run's own rows of a file list or of the questions (the cleanup pages' redesign, 2026-12-27:
 * a run's tiles open that run's books). The same rows as run-detail.ts counts: the files this run
 * was the first to see (`run_id`), still there (`gone_at IS NULL`), so a list's total is the sum of
 * that run's `outcomes` the list holds (the lists "new" and "added" split the better copies by
 * whether they are in Calibre yet, as the lists without a run do); "reviews" is every question the
 * run left, answered or not (run-detail's `newReview`), each with its `decision`.
 * From calibre_arrival_files_run (run_id, outcome), in the index's own order: no sort, and only
 * the run's rows are read.
 */
function runList(
  db: Database.Database,
  list: string,
  runId: number,
  off: number,
  lim: number,
  libraryId: string | null,
  reason: string | null = null,
): { total: number; items: unknown[] } {
  if (list !== 'copies' && !RUN_LISTS.includes(list))
    throw new Error(`This list is not kept per run: ${list}`);
  const run = db.prepare('SELECT library_id FROM calibre_arrival_runs WHERE id = ?').get(runId) as
    | { library_id: string | null }
    | undefined;
  // A run of another library has no rows here.
  if (!run || (libraryId && run.library_id && run.library_id !== libraryId))
    return { total: 0, items: [] };
  if (list === 'copies')
    return runCopies(listDb(db), { runId, reason, offset: off, limit: lim, where: ofFile() });
  if (list === 'reviews') {
    const total = (
      listDb(db)
        .prepare(
          searching()
            ? `SELECT COUNT(*) AS n FROM calibre_arrival_reviews r ${REVIEW_FILES} WHERE r.run_id = ?${ofReview()}`
            : 'SELECT COUNT(*) AS n FROM calibre_arrival_reviews WHERE run_id = ?',
        )
        .get(runId) as {
        n: number;
      }
    ).n;
    const items = listDb(db)
      .prepare(
        `SELECT r.id, r.kind, r.file_id, r.calibre_id, r.calibre_uuid, r.calibre_library_id, r.detail_json,
           r.run_id, r.created_at, r.unit_id,
           COALESCE(f.rel_path, u.rel_path) AS rel_path, COALESCE(f.pair_key, u.pair_key) AS pair_key,
           r.decision, r.decided_at, r.applied_at
         FROM calibre_arrival_reviews r
         LEFT JOIN calibre_arrival_files f ON f.id = r.file_id
         LEFT JOIN calibre_arrival_units u ON u.id = r.unit_id
         WHERE r.run_id = ?${ofReview()} ORDER BY r.id LIMIT ? OFFSET ?`,
      )
      .all(runId, lim, off);
    return { total, items };
  }
  const outs = [...LIST_OUTCOMES[list]].sort();
  const ph = outs.map(() => '?').join(', ');
  const where = `WHERE run_id = ? AND outcome IN (${ph}) AND gone_at IS NULL${LIST_WHERE[list] ?? ''}${ofFile()}`;
  const total = (
    listDb(db)
      .prepare(
        `SELECT COUNT(*) AS n FROM calibre_arrival_files INDEXED BY calibre_arrival_files_run ${where}`,
      )
      .get(runId, ...outs) as { n: number }
  ).n;
  const items = listDb(db)
    .prepare(
      `SELECT id, pair_key, rel_path, size, mtime_ms, format, kind, outcome, detail, calibre_id, calibre_uuid,
         calibre_library_id,
         run_id, decided_at, archive_id, json_extract(facts_json, '$.title') AS title,
         json_extract(facts_json, '$.addedAs.calibreId') AS added_as
       FROM calibre_arrival_files INDEXED BY calibre_arrival_files_run
       ${where} ORDER BY outcome, id LIMIT ? OFFSET ?`,
    )
    .all(runId, ...outs, lim, off);
  return { total, items };
}

/** One folded list, paged (offset/limit at most 200). */
export function arrivalsList(
  db: Database.Database,
  list: string,
  offset = 0,
  limit = 50,
  /** Manga part B: one library's lists (its folders, runs, batches, books); null = every one. */
  libraryId: string | null = null,
  /** Only the rows of this run (RUN_LISTS); null = the list as it is now, whichever run. */
  runId: number | null = null,
  /** "copies": only the rows kept out for this reason. */
  reason: string | null = null,
): { total: number; items: unknown[]; reasons?: { id: string; label: string; n: number }[] } {
  const lim = Math.min(200, Math.max(1, limit));
  const off = Math.max(0, offset);
  if (runId !== null) return runList(db, list, runId, off, lim, libraryId, reason);
  const L = libraryId ? [libraryId] : [];
  const rows = listDb(db);
  const ofPairs = (col: string) =>
    libraryId
      ? ` AND ${col} IN (SELECT pair_key FROM calibre_arrival_pairs WHERE library_id = ?)`
      : '';
  const ofRuns = libraryId
    ? ' AND (r.run_id IS NULL OR r.run_id IN (SELECT id FROM calibre_arrival_runs WHERE library_id = ?))'
    : '';
  if (LIST_OUTCOMES[list]) {
    const outs = LIST_OUTCOMES[list];
    const ph = outs.map(() => '?').join(', ');
    const total = (
      rows
        .prepare(
          `SELECT COUNT(*) AS n FROM calibre_arrival_files INDEXED BY calibre_arrival_files_outcome
           WHERE outcome IN (${ph}) AND gone_at IS NULL${LIST_WHERE[list] ?? ''}${ofPairs('pair_key')}${ofFile()}`,
        )
        .get(...outs, ...L) as { n: number }
    ).n;
    const items = rows
      .prepare(
        `SELECT id, pair_key, rel_path, size, mtime_ms, format, kind, outcome, detail, calibre_id, calibre_uuid,
           calibre_library_id,
           run_id, decided_at, archive_id, json_extract(facts_json, '$.title') AS title,
           json_extract(facts_json, '$.addedAs.calibreId') AS added_as
         FROM calibre_arrival_files INDEXED BY calibre_arrival_files_outcome
         WHERE outcome IN (${ph}) AND gone_at IS NULL${LIST_WHERE[list] ?? ''}${ofPairs('pair_key')}${ofFile()}
         ORDER BY outcome, pair_key, id LIMIT ? OFFSET ?`,
      )
      .all(...outs, ...L, lim, off);
    return { total, items };
  }
  if (list === 'pictures') {
    // Manga part C: each picture book a folder makes (a several-volume archive's volumes under it).
    const total = (
      rows
        .prepare(
          `SELECT COUNT(*) AS n FROM calibre_arrival_units u INDEXED BY calibre_arrival_units_pair
           ${whenSearching('LEFT JOIN calibre_arrival_files f ON f.id = u.file_id')}
           WHERE u.gone_at IS NULL AND u.pair_key IN (SELECT pair_key FROM calibre_arrival_pairs${libraryId ? ' WHERE library_id = ?' : ''})${ofUnit()}`,
        )
        .get(...L) as { n: number }
    ).n;
    const items = (
      rows
        .prepare(
          `SELECT u.id, u.pair_key, u.kind, u.rel_path, u.entry_prefix, u.parent_id, u.pages, u.bytes, u.state,
             u.detail, u.attempts, u.epub_size, u.meta_json, u.identify_json, u.result_json, u.file_id,
             f.outcome, f.detail AS file_detail, f.calibre_id, json_extract(f.facts_json, '$.title') AS title,
             json_extract(f.facts_json, '$.held') AS held
           FROM calibre_arrival_units u INDEXED BY calibre_arrival_units_pair
           LEFT JOIN calibre_arrival_files f ON f.id = u.file_id
           WHERE u.gone_at IS NULL AND u.pair_key IN (SELECT pair_key FROM calibre_arrival_pairs${libraryId ? ' WHERE library_id = ?' : ''})${ofUnit()}
           ORDER BY u.pair_key, COALESCE(u.parent_id, u.id), u.id LIMIT ? OFFSET ?`,
        )
        .all(...L, lim, off) as {
        meta_json: string;
        identify_json: string | null;
        result_json: string | null;
      }[]
    ).map((r) => {
      const meta = JSON.parse(r.meta_json) as {
        titleHint?: string;
        mokuroRel?: string;
        format?: string;
        split?: number;
        extras?: unknown[];
        extrasDecided?: boolean;
        extrasKept?: string[];
        extrasSwap?: unknown[];
      };
      const ident = r.identify_json
        ? (JSON.parse(r.identify_json) as Record<string, unknown>)
        : null;
      const res = r.result_json
        ? (JSON.parse(r.result_json) as { check?: { epubImages?: number | null } })
        : null;
      return {
        ...r,
        meta_json: undefined,
        identify_json: undefined,
        result_json: undefined,
        titleHint: meta.titleHint ?? null,
        mokuro: !!meta.mokuroRel,
        format: meta.format ?? null,
        split: meta.split ?? null,
        // A volume's extras: how many, and once compared, how many the book gets (the rest are
        // already among its pages; the original kept beside the EPUB has them all).
        extras: meta.extras?.length
          ? {
              total: meta.extras.length,
              added: meta.extrasDecided ? (meta.extrasKept ?? []).length : null,
              coloured: meta.extrasDecided ? (meta.extrasSwap ?? []).length : null,
            }
          : null,
        identify: ident,
        shown: res?.check?.epubImages ?? null,
      };
    });
    return { total, items };
  }
  if (list === 'archives') {
    const total = (
      rows
        .prepare(
          `SELECT COUNT(*) AS n FROM calibre_arrival_archives WHERE 1 = 1${ofPairs('pair_key')}${found.text('rel_path')}`,
        )
        .get(...L) as { n: number }
    ).n;
    const items = rows
      .prepare(
        `SELECT id, pair_key, rel_path, size, state, detail, books, volumes_json, listed_at, unpacked_at
         FROM calibre_arrival_archives WHERE 1 = 1${ofPairs('pair_key')}${found.text('rel_path')} ORDER BY id DESC LIMIT ? OFFSET ?`,
      )
      .all(...L, lim, off);
    return { total, items };
  }
  if (list === 'reviews') {
    // The questions by what each copy is better at, for the chips and the answer to many at once.
    const open = rows
      .prepare(
        `SELECT r.id, r.kind, r.detail_json
         FROM calibre_arrival_reviews r INDEXED BY calibre_arrival_reviews_open
         ${whenSearching(REVIEW_FILES)} WHERE r.decision IS NULL${ofRuns}${ofReview()} ORDER BY r.id`,
      )
      .all(...L) as { id: number; kind: string; detail_json: string | null }[];
    const grouped = open.map((r) => ({ id: r.id, group: questionGroup(r.kind, r.detail_json) }));
    const reasons = countGroups(grouped.map((g) => g.group));
    const chosen = reason ? grouped.filter((g) => g.group.id === reason) : null;
    const only = chosen ? ' AND r.id IN (SELECT value FROM json_each(?))' : '';
    const ids = chosen ? [JSON.stringify(chosen.map((g) => g.id))] : [];
    const total = chosen
      ? chosen.length
      : (
          rows
            .prepare(
              `SELECT COUNT(*) AS n FROM calibre_arrival_reviews r INDEXED BY calibre_arrival_reviews_open
           ${whenSearching(REVIEW_FILES)} WHERE r.decision IS NULL${ofRuns}${ofReview()}`,
            )
            .get(...L) as { n: number }
        ).n;
    const items = rows
      .prepare(
        `SELECT r.id, r.kind, r.file_id, r.calibre_id, r.calibre_uuid, r.calibre_library_id, r.detail_json,
           r.run_id, r.created_at, r.unit_id,
           COALESCE(f.rel_path, u.rel_path) AS rel_path, COALESCE(f.pair_key, u.pair_key) AS pair_key
         FROM calibre_arrival_reviews r INDEXED BY calibre_arrival_reviews_open
         LEFT JOIN calibre_arrival_files f ON f.id = r.file_id
         LEFT JOIN calibre_arrival_units u ON u.id = r.unit_id
         WHERE r.decision IS NULL${ofRuns}${ofReview()}${only} ORDER BY r.id LIMIT ? OFFSET ?`,
      )
      .all(...L, ...ids, lim, off) as { kind: string; detail_json: string | null }[];
    return {
      total,
      items: items.map((it) => {
        const g = questionGroup(it.kind, it.detail_json);
        return g.id === 'other' ? it : { ...it, reasonLabel: g.label };
      }),
      reasons,
    };
  }
  if (list === 'chosen') {
    // Choices made on "To look at" that no run has applied yet: shown so a choice can be taken
    // back (they left the list above once made, with no way to change them). A small table.
    // A choice about a file not yet in Calibre takes effect at once and can still be changed
    // until an On run has started after it.
    const where = `WHERE r.decision IS NOT NULL AND (r.applied_at IS NULL OR (
        r.kind IN ('better_copy', 'cross_copy')
        AND r.file_id IN (SELECT id FROM calibre_arrival_files
          WHERE outcome <> 'added' AND json_extract(facts_json, '$.addedAs') IS NULL)
        AND r.decided_at >= (SELECT COALESCE(MAX(started_at), 0) FROM calibre_arrival_runs
          WHERE state = 'done' AND mode = 'on')))${ofRuns}${ofReview()}`;
    const total = (
      rows
        .prepare(
          `SELECT COUNT(*) AS n FROM calibre_arrival_reviews r ${whenSearching(REVIEW_FILES)} ${where}`,
        )
        .get(...L) as { n: number }
    ).n;
    const items = rows
      .prepare(
        `SELECT r.id, r.kind, r.decision, r.decided_at, r.calibre_id, r.detail_json, r.unit_id,
           COALESCE(f.rel_path, u.rel_path) AS rel_path
         FROM calibre_arrival_reviews r
         LEFT JOIN calibre_arrival_files f ON f.id = r.file_id
         LEFT JOIN calibre_arrival_units u ON u.id = r.unit_id
         ${where} ORDER BY r.decided_at DESC LIMIT ? OFFSET ?`,
      )
      .all(...L, lim, off);
    return { total, items };
  }
  if (list === 'hand') {
    const total = (
      rows
        .prepare(
          `SELECT COUNT(*) AS n FROM calibre_known_books WHERE origin IN ('hand', 'format', 'lang-move')${libraryId ? ' AND library_id = ?' : ''}${found.book('calibre_uuid')}`,
        )
        .get(...L) as { n: number }
    ).n;
    const items = rows
      .prepare(
        `SELECT calibre_id, calibre_uuid, origin, added_at, settled_at, run_id FROM calibre_known_books
         WHERE origin IN ('hand', 'format', 'lang-move')${libraryId ? ' AND library_id = ?' : ''}${found.book('calibre_uuid')} ORDER BY added_at DESC LIMIT ? OFFSET ?`,
      )
      .all(...L, lim, off);
    return { total, items };
  }
  if (list === 'runs') {
    const total = (
      rows
        .prepare(
          `SELECT COUNT(*) AS n FROM calibre_arrival_runs${libraryId ? ' WHERE library_id = ?' : ''}`,
        )
        .get(...L) as { n: number }
    ).n;
    const items = (
      rows
        .prepare(
          `SELECT id, CASE WHEN json_extract(progress_json, '$.followUp') = 'settle' THEN 'files settled'
             ELSE trigger END AS trigger, mode, state, phase, started_at, finished_at, report_json, error
           FROM calibre_arrival_runs${libraryId ? ' WHERE library_id = ?' : ''} ORDER BY id DESC LIMIT ? OFFSET ?`,
        )
        .all(...L, lim, off) as { report_json: string | null }[]
    ).map((r) => ({
      ...r,
      report: r.report_json ? JSON.parse(r.report_json) : null,
      report_json: undefined,
    }));
    return { total, items };
  }
  if (list === 'batches') {
    const total = (
      rows
        .prepare(
          `SELECT COUNT(*) AS n FROM calibre_arrival_batches b WHERE 1 = 1${libraryId ? ' AND library_id = ?' : ''}${ofBatch()}`,
        )
        .get(...L) as { n: number }
    ).n;
    const items = rows
      .prepare(
        `SELECT b.id, b.run_id, b.kind, b.state, b.undo_of, b.item_count, b.created_at, b.finished_at, b.error,
           (SELECT COUNT(*) FROM calibre_arrival_batch_items i WHERE i.batch_id = b.id AND i.state IN ('added', 'removed')) AS done,
           (SELECT COUNT(*) FROM calibre_arrival_batch_items i WHERE i.batch_id = b.id AND i.state = 'failed') AS failed,
           EXISTS (SELECT 1 FROM calibre_arrival_batches u WHERE u.undo_of = b.id) AS undone
         FROM calibre_arrival_batches b WHERE 1 = 1${libraryId ? ' AND b.library_id = ?' : ''}${ofBatch()} ORDER BY b.id DESC LIMIT ? OFFSET ?`,
      )
      .all(...L, lim, off);
    return { total, items };
  }
  throw new Error(`No such list: ${list}`);
}

/**
 * The reader's book of every row of a page that names a Calibre book (the cleanup pages'
 * redesign, 2026-12-27: "Open in the library" on the daily run's rows): `reader_book_id` on a row
 * with a Calibre id (the book a better copy became, `added_as`, before the one it was compared
 * with, as the page's row shows that book), and `readerBookId` on each kept book of a run's
 * report (the list "runs"). null: the book is not in the reader, or is missing. Reading only:
 * `lookup` is asked once per library on the page (one library, unless a row is a copy of another
 * library's book), with every id of the page at once.
 */
export function withReaderBookIds<T>(
  items: T[],
  /** The library of a row that names none: the one the list was asked for. */
  libraryId: string | null,
  lookup: (libraryId: string, calibreIds: number[]) => Record<string, string | null>,
): T[] {
  type Row = Record<string, unknown>;
  type Kept = { calibreId?: unknown };
  const idOf = (v: unknown) => (typeof v === 'number' && Number.isSafeInteger(v) && v > 0 ? v : 0);
  const rowLib = (r: Row) =>
    typeof r.calibre_library_id === 'string' && r.calibre_library_id
      ? r.calibre_library_id
      : // A run's row is of the run's own library; the page asks for one library's runs.
        libraryId;
  const rowId = (r: Row) => idOf(r.added_as) || idOf(r.calibre_id);
  const keptOf = (r: Row): Kept[] => {
    const books = (r.report as { keptChanged?: { books?: unknown } } | null | undefined)
      ?.keptChanged?.books;
    return Array.isArray(books) ? (books as Kept[]) : [];
  };
  const wanted = new Map<string, Set<number>>();
  const want = (lib: string | null, id: number) => {
    if (!lib || !id) return;
    if (!wanted.has(lib)) wanted.set(lib, new Set());
    wanted.get(lib)!.add(id);
  };
  for (const it of items) {
    if (!it || typeof it !== 'object') continue;
    const r = it as Row;
    want(rowLib(r), rowId(r));
    for (const b of keptOf(r)) want(libraryId, idOf(b.calibreId));
  }
  if (wanted.size === 0) return items;
  const found = new Map<string, Record<string, string | null>>();
  for (const [lib, ids] of wanted) found.set(lib, lookup(lib, [...ids]));
  const bookOf = (lib: string | null, id: number) =>
    (lib && id ? found.get(lib)?.[String(id)] : null) ?? null;
  return items.map((it) => {
    if (!it || typeof it !== 'object') return it;
    const r = it as Row;
    const kept = keptOf(r);
    if (!rowId(r) && kept.length === 0) return it;
    const out: Row = { ...r };
    if (rowId(r)) out.reader_book_id = bookOf(rowLib(r), rowId(r));
    if (kept.length) {
      const report = r.report as { keptChanged: { books: Kept[] } };
      out.report = {
        ...report,
        keptChanged: {
          ...report.keptChanged,
          books: kept.map((b) => ({ ...b, readerBookId: bookOf(libraryId, idOf(b.calibreId)) })),
        },
      };
    }
    return out as T;
  });
}

/**
 * Manga part C: a folder's picture books by where they are (planned, waiting to settle, being
 * converted, converted and checked, held for you, not books, failed) and how many would be added.
 */
export function pictureCounts(db: Database.Database, pairKey: string) {
  const out: Record<string, number> = {
    waiting: 0,
    queued: 0,
    converting: 0,
    converted: 0,
    listed: 0,
    held: 0,
    failed: 0,
  };
  for (const r of db
    .prepare(
      `SELECT state, COUNT(*) AS n FROM calibre_arrival_units INDEXED BY calibre_arrival_units_pair
       WHERE pair_key = ? AND gone_at IS NULL AND kind <> 'archive' GROUP BY state`,
    )
    .all(pairKey) as { state: string; n: number }[])
    out[r.state] = r.n;
  // A several-volume archive is no book itself; its volumes are.
  const splitArchives = (
    db
      .prepare(
        `SELECT COUNT(*) AS n FROM calibre_arrival_units INDEXED BY calibre_arrival_units_pair
         WHERE pair_key = ? AND gone_at IS NULL AND kind = 'archive' AND state <> 'converted'`,
      )
      .get(pairKey) as { n: number }
  ).n;
  const files = db
    .prepare(
      `SELECT f.outcome, json_extract(f.facts_json, '$.held') AS held,
         json_extract(f.facts_json, '$.addedAs') IS NOT NULL AS addedAs, COUNT(*) AS n
       FROM calibre_arrival_units u INDEXED BY calibre_arrival_units_pair
       JOIN calibre_arrival_files f ON f.id = u.file_id
       WHERE u.pair_key = ? AND u.gone_at IS NULL GROUP BY f.outcome, held, addedAs`,
    )
    .all(pairKey) as { outcome: string; held: string | null; addedAs: number; n: number }[];
  const sum = (pred: (r: { outcome: string; held: string | null; addedAs: number }) => boolean) =>
    files.filter(pred).reduce((a, r) => a + r.n, 0);
  // A better copy keeps the outcome 'better' once added (with $.addedAs): added, not to add.
  const added = (r: { outcome: string; addedAs: number }) =>
    r.outcome === 'added' || (r.outcome === 'better' && r.addedAs === 1);
  return {
    ...out,
    archives: splitArchives,
    wouldAdd: sum(
      (r) => (r.outcome === 'new' || r.outcome === 'better') && r.held === null && !added(r),
    ),
    notIdentified: sum((r) => r.held !== null && r.held !== 'you'),
    copies: sum((r) => r.outcome === 'identical' || r.outcome === 'duplicate'),
    added: sum(added),
  };
}

const csvCell = (v: unknown) => {
  const s = v === null || v === undefined ? '' : String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/**
 * The "Not imported" list (file, format, reason) as CSV, for the page's download: the same files
 * as the list (manga part D1: it added the too-long files, which have their own list, and took
 * every library's).
 */
export function notImportedCsv(db: Database.Database, libraryId: string | null = null): string {
  const rows = db
    .prepare(
      `SELECT pair_key, rel_path, size, format, outcome, detail FROM calibre_arrival_files INDEXED BY calibre_arrival_files_outcome
       WHERE outcome IN ('not_imported', 'unreadable') AND gone_at IS NULL${
         libraryId
           ? ' AND pair_key IN (SELECT pair_key FROM calibre_arrival_pairs WHERE library_id = ?)'
           : ''
       } ORDER BY outcome, pair_key, id`,
    )
    .all(...(libraryId ? [libraryId] : [])) as {
    pair_key: string;
    rel_path: string;
    size: number;
    format: string | null;
    outcome: string;
    detail: string | null;
  }[];
  const lines = ['source,file,size,format,reason'];
  for (const r of rows)
    lines.push(
      [
        r.pair_key.split('|').slice(1).join('|'),
        r.rel_path,
        r.size,
        r.format ?? '',
        r.detail ?? r.outcome,
      ]
        .map(csvCell)
        .join(','),
    );
  return lines.join('\n') + '\n';
}
