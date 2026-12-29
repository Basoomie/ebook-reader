/**
 * Turns a parsed library search (query-parser.ts) into SQL conditions on the book
 * query (WP7a). Every condition is a filter on `b` (books) checked while SQLite walks
 * the books in page order, so the plan stays "SCAN b USING INDEX books_added":
 *
 * - title: books.title only (title_fold for text and `=`).
 * - author/series/tag and plain text: the matching author, series and tag ids are
 *   computed once per term from their small tables (IN (SELECT ...)), never per book.
 * - chars: books.char_count; books without a count never match (also when negated). Only books
 *   counted in characters; words: books.word_count, only books counted in words (English library
 *   part G: their own language is in the user's wordCountLanguages, word-units.ts).
 * - rating/ratings/readers: the store ratings' columns (migration 33), myrating: books.rating;
 *   books without a value never match (also when negated).
 * - kept: (any tab) and, on the Series tab, rating:/ratings:/readers: test the series' figures
 *   (series-figures.ts): the matching series as one JSON list. Without figures, kept: matches
 *   nothing.
 * - level: books.natively_level (the Natively level, migration 32); books without one never
 *   match (also when negated).
 * - status/favorite: the user's own book-state records (sync_records primary key
 *   user_id, kind, id = book id). No record = unread / not a favorite.
 * - /regex/: ttu_regexp() (regexp.ts). Queries that use it run in the search worker.
 * - text and `=` match the folded copies (title_fold, name_fold; fold.ts), so full-width
 *   and half-width letters and digits match alike; patterns see the original text.
 */
import { wordBookSql } from '../counts/word-units';
import type Database from 'better-sqlite3';
import { foldForSearch } from './fold';
import type { Matcher, ParsedQuery, QueryStatus, QueryTerm, TextField } from './query-parser';
import { nextInSeriesSelect } from './next-in-series';
import { guardedSql } from './tag-terms';

/**
 * Up to this many books, an author:, illustrator: or tag: filter lets SQLite start from those books
 * (and sort them); above it SQLite walks all books in date order and stops at the page.
 * Measured on the real library (WP7a): starting from the ~20k "Unknown" books took
 * ~225 ms, walking takes ~30 ms; for a handful of books starting from them takes ~1 ms
 * against ~50 ms for a walk that finds nothing early.
 */
export const SMALL_SET = 2000;

/**
 * How many books an author/tag filter names, counted through the index (cheap), or
 * Infinity when unknown (no database, or a pattern: never run a user pattern on the main
 * thread).
 */
function linkCount(
  db: Database.Database | undefined,
  field: 'author' | 'illustrator' | 'tag',
  matchers: Matcher[],
): number {
  if (!db || matchers.some((m) => m.kind === 'regex')) return Infinity;
  const name = anyMatcherSql('name', matchers);
  const sql =
    field === 'author'
      ? `SELECT COUNT(*) AS n FROM book_authors WHERE author_id IN (SELECT id FROM authors WHERE ${name.sql})`
      : field === 'illustrator'
        ? `SELECT COUNT(*) AS n FROM book_illustrators WHERE illustrator_id IN (SELECT id FROM illustrators WHERE ${name.sql})`
        : `SELECT COUNT(*) AS n FROM book_tags WHERE tag_id IN (SELECT id FROM tags WHERE ${name.sql})`;
  let n = (db.prepare(sql).get(...name.params) as { n: number }).n;
  if (field === 'tag') {
    // The books found through a term's other label (an upper bound: the guard isn't counted).
    const other = anyMatcherSql('o.label', matchers);
    n += (
      db
        .prepare(
          `SELECT COUNT(*) AS n FROM term_labels o
             CROSS JOIN term_labels l ON l.term = o.term AND l.label <> o.label
             CROSS JOIN tags t ON t.name = l.label CROSS JOIN book_tags bt ON bt.tag_id = t.id
            WHERE ${other.sql}`,
        )
        .get(...other.params) as { n: number }
    ).n;
  }
  return n;
}

/** "" to let SQLite start from a small set of books, "+" to keep the date-order walk. */
export function setPrefix(count: number): '' | '+' {
  return count <= SMALL_SET ? '' : '+';
}

export interface SqlCondition {
  sql: string;
  params: unknown[];
}

/**
 * Terms on series and author figures (series-figures.ts `figureTerms`): the condition for such a
 * term, or null for any other term.
 */
export interface FigureTermSql {
  termSql(term: QueryTerm): SqlCondition | null;
}

/** A LIKE pattern (escape character "!") matching `term` anywhere, with %, _ and ! taken literally. */
export function likePattern(term: string): string {
  return `%${term.replace(/[!%_]/g, (c) => `!${c}`)}%`;
}

/**
 * One matcher on a text column (`b.title`, `name`, `gn.name`). Text and `=` compare the
 * folded copy `<column>_fold` with the folded value (fold.ts: full-width = half-width,
 * any case); a /pattern/ runs on the original text.
 */
export function matcherSql(column: string, m: Matcher): SqlCondition {
  if (m.kind === 'regex') {
    return { sql: `ttu_regexp(?, ?, ${column})`, params: [m.source, m.ignoreCase ? 'i' : ''] };
  }
  const folded = `${column}_fold`;
  if (m.exact) return { sql: `${folded} = ?`, params: [foldForSearch(m.value)] };
  return { sql: `${folded} LIKE ? ESCAPE '!'`, params: [likePattern(foldForSearch(m.value))] };
}

/** Any of the matchers on one column. */
export function anyMatcherSql(column: string, matchers: Matcher[]): SqlCondition {
  const parts = matchers.map((m) => matcherSql(column, m));
  return {
    sql: parts.length === 1 ? parts[0].sql : `(${parts.map((p) => p.sql).join(' OR ')})`,
    params: parts.flatMap((p) => p.params),
  };
}

function fieldSql(field: TextField, matchers: Matcher[], db?: Database.Database): SqlCondition {
  if (field === 'title') return anyMatcherSql('b.title', matchers);
  const name = anyMatcherSql('name', matchers);
  switch (field) {
    case 'author':
      return {
        sql: `${setPrefix(linkCount(db, 'author', matchers))}b.id IN (SELECT ba.book_id FROM book_authors ba
                        WHERE ba.author_id IN (SELECT id FROM authors WHERE ${name.sql}))`,
        params: name.params,
      };
    case 'illustrator':
      return {
        sql: `${setPrefix(linkCount(db, 'illustrator', matchers))}b.id IN (SELECT bi.book_id FROM book_illustrators bi
                        WHERE bi.illustrator_id IN (SELECT id FROM illustrators WHERE ${name.sql}))`,
        params: name.params,
      };
    case 'series':
      return {
        sql: `IFNULL(b.series_id IN (SELECT id FROM series WHERE ${name.sql}), 0)`,
        params: name.params,
      };
    case 'tag': {
      // One tag across languages (Q8): a book also matches through the other label of a term
      // one of its tags counts as (tag:fantasy finds 「ファンタジー」), never through a label the
      // guard keeps from its term (tag-terms.ts). Matching by the book's own tag names is as before.
      // CROSS JOIN keeps the order labels -> tags -> links: left to itself SQLite scanned every
      // book_tags row (230-300 ms a search on the live copy, PC).
      const other = anyMatcherSql('o.label', matchers);
      return {
        sql: `${setPrefix(linkCount(db, 'tag', matchers))}b.id IN (SELECT bt.book_id FROM book_tags bt
                        WHERE bt.tag_id IN (SELECT id FROM tags WHERE ${name.sql})
                      UNION ALL
                      SELECT bt.book_id FROM term_labels o
                        CROSS JOIN term_labels l ON l.term = o.term AND l.label <> o.label
                        CROSS JOIN tags t ON t.name = l.label
                        CROSS JOIN book_tags bt ON bt.tag_id = t.id
                       WHERE ${other.sql} AND NOT ${guardedSql('l', 'bt.book_id')})`,
        params: [...name.params, ...other.params],
      };
    }
  }
}

/**
 * lang: (2026-12-07): the book's languages (books.languages, Calibre's codes; an upload's own).
 * A book without one matches only `none`; `only` (lang:=ja): none of its languages is another.
 * Mirrors languages.ts languagesMatch (the offline Library).
 */
function langSql(codes: readonly string[], none: boolean, only: boolean): SqlCondition {
  const list = codes.map(() => '?').join(',');
  const empty = "IFNULL(json_array_length(NULLIF(b.languages, '')), 0) = 0";
  const parts: string[] = [];
  if (none) parts.push(empty);
  if (codes.length > 0) {
    parts.push(
      only
        ? `(NOT ${empty} AND NOT EXISTS (SELECT 1 FROM json_each(b.languages) j WHERE j.value NOT IN (${list})))`
        : `EXISTS (SELECT 1 FROM json_each(b.languages) j WHERE j.value IN (${list}))`,
    );
  }
  return {
    sql: parts.length === 1 ? parts[0] : `(${parts.join(' OR ')})`,
    params: [...codes],
  };
}

/** Plain text and bare patterns: the title, any author or illustrator name, or the series name. */
function anySql(m: Matcher): SqlCondition {
  const title = matcherSql('b.title', m);
  const series = fieldSql('series', [m]);
  const author = fieldSql('author', [m]);
  const illustrator = fieldSql('illustrator', [m]);
  return {
    sql: `(${title.sql} OR ${series.sql} OR ${author.sql} OR ${illustrator.sql})`,
    params: [...title.params, ...series.params, ...author.params, ...illustrator.params],
  };
}

const REAL_STATUSES: QueryStatus[] = ['unread', 'reading', 'completed', 'dropped'];

function statusRecords(userId: string, statuses: QueryStatus[]): SqlCondition {
  return {
    sql: `SELECT id FROM sync_records
           WHERE user_id = ? AND kind = 'book-status' AND deleted_at IS NULL
             AND json_extract(data, '$.status') IN (${statuses.map(() => '?').join(',')})`,
    params: [userId, ...statuses],
  };
}

function statusSql(userId: string, values: QueryStatus[]): SqlCondition {
  // `next` is not a status: the next volume of a series you are reading (next-in-series.ts).
  if (values.includes('next')) {
    const next = nextInSeriesSelect(userId);
    const nextCond = { sql: `b.id IN (SELECT id FROM (${next.sql}))`, params: next.params };
    const rest = values.filter((v) => v !== 'next');
    if (rest.length === 0) return nextCond;
    const other = statusSql(userId, rest);
    return {
      sql: `(${other.sql} OR ${nextCond.sql})`,
      params: [...other.params, ...nextCond.params],
    };
  }
  // No record means unread, so "unread or X" is "none of the other statuses".
  if (values.includes('unread')) {
    const others = REAL_STATUSES.filter((s) => !values.includes(s));
    if (others.length === 0) return { sql: '1', params: [] };
    const sub = statusRecords(userId, others);
    return { sql: `b.id NOT IN (${sub.sql})`, params: sub.params };
  }
  const sub = statusRecords(userId, values);
  return { sql: `b.id IN (${sub.sql})`, params: sub.params };
}

function favoriteSql(userId: string, value: boolean): SqlCondition {
  return {
    sql: `b.id ${value ? 'IN' : 'NOT IN'} (SELECT id FROM sync_records
           WHERE user_id = ? AND kind = 'book-favorite' AND deleted_at IS NULL
             AND json_extract(data, '$.favorite') = 1)`,
    params: [userId],
  };
}

/** hardcover: (Hardcover shelf sync, 2026-12-08): the books matched to entries of these shelves. */
function hardcoverSql(values: string[]): SqlCondition {
  return {
    sql: `b.id IN (SELECT l.book_id FROM hardcover_links l JOIN hardcover_entries e
           ON e.hc_book_id = l.hc_book_id
           WHERE e.list IN (${values.map(() => '?').join(',')}))`,
    params: values,
  };
}

/**
 * bookmeter: (Bookmeter sync, 2026-11-25): the books matched to entries of these 読書メーター
 * lists (bookmeter_links / bookmeter_entries, every account).
 */
function bookmeterSql(values: string[]): SqlCondition {
  return {
    sql: `b.id IN (SELECT l.book_id FROM bookmeter_links l JOIN bookmeter_entries e
           ON e.account_id = l.account_id AND e.listing_id = l.listing_id
           WHERE e.list IN (${values.map(() => '?').join(',')}))`,
    params: values,
  };
}

/**
 * on:device (WP15e): the books in the asking device's "device-books" record. Without a
 * device (a token that never registered one) nothing matches.
 */
function deviceSql(userId: string, deviceId: string | null): SqlCondition {
  if (!deviceId) return { sql: '0', params: [] };
  return {
    sql: `b.id IN (SELECT j.value FROM sync_records r, json_each(r.data, '$.bookIds') j
           WHERE r.user_id = ? AND r.kind = 'device-books' AND r.id = ? AND r.deleted_at IS NULL)`,
    params: [userId, deviceId],
  };
}

/**
 * on:audio (Season 2 Phase 9): the books whose audio the asking device has downloaded, the
 * `audioBookIds` of its "device-books" record. Without a device, or a record without the
 * list (a device on an older version), nothing matches.
 */
function deviceAudioSql(userId: string, deviceId: string | null): SqlCondition {
  if (!deviceId) return { sql: '0', params: [] };
  return {
    sql: `b.id IN (SELECT j.value FROM sync_records r, json_each(r.data, '$.audioBookIds') j
           WHERE r.user_id = ? AND r.kind = 'device-books' AND r.id = ? AND r.deleted_at IS NULL)`,
    params: [userId, deviceId],
  };
}

/** audience: (2026-12-28): the worked-out or corrected answer; BL and TL are stage 5's genres. */
const AUDIENCE_ANSWERS = { male: [1, 3], female: [2, 3], unknown: [4] } as const;
const AUDIENCE_GENRES = { bl: 'ボーイズラブ', tl: 'ティーンズラブ' } as const;

function audienceSql(
  values: readonly (keyof typeof AUDIENCE_ANSWERS | keyof typeof AUDIENCE_GENRES)[],
  db?: Database.Database,
): SqlCondition {
  const parts: SqlCondition[] = [];
  const answers = new Set<number>();
  for (const v of values) {
    if (v === 'bl' || v === 'tl')
      parts.push(fieldSql('tag', [{ kind: 'text', value: AUDIENCE_GENRES[v], exact: true }], db));
    else for (const a of AUDIENCE_ANSWERS[v]) answers.add(a);
  }
  // "+": thousands of books each, so the newest come faster by walking the date order.
  if (answers.size > 0)
    parts.push({
      sql: `+b.id IN (SELECT book_id FROM book_audience WHERE value IN (${[...answers].join(',')}))`,
      params: [],
    });
  return {
    sql: `(${parts.map((p) => p.sql).join(' OR ')})`,
    params: parts.flatMap((p) => p.params),
  };
}

const RANGE_COLUMNS = {
  rating: 'b.rating_x10',
  ratings: 'b.rating_count',
  readers: 'b.readers',
  myrating: '(NULLIF(b.rating, 0) * 5)',
} as const;

function charsSql(min: number | null, max: number | null, column = 'b.char_count'): SqlCondition {
  const parts = [`${column} IS NOT NULL`];
  const params: unknown[] = [];
  if (min !== null) {
    parts.push(`${column} >= ?`);
    params.push(min);
  }
  if (max !== null) {
    parts.push(`${column} <= ?`);
    params.push(max);
  }
  return { sql: `(${parts.join(' AND ')})`, params };
}

/**
 * One term as SQL. With `db`, author:/tag: filters pick their plan by size (SMALL_SET);
 * without it they always walk books in date order. `deviceId` is the asking device
 * (on:device).
 */
export function termSql(
  term: QueryTerm,
  userId: string,
  db?: Database.Database,
  deviceId: string | null = null,
  figures?: FigureTermSql,
): SqlCondition {
  const figure = figures?.termSql(term);
  if (figure) return figure;
  // kept: needs the figures; a caller without them lists nothing for it.
  if (term.type === 'kept') return { sql: '0', params: [] };
  if (term.type === 'added') {
    const zone = catalogTimeZone();
    const min = term.min === null ? null : zonedDayStart(term.min, zone);
    const max = term.max === null ? null : zonedDayStart(nextDayKey(term.max), zone) - 1;
    const range = charsSql(min, max, 'b.added_at');
    return term.negated ? { sql: `NOT ${range.sql}`, params: range.params } : range;
  }
  if (term.type === 'chars' || term.type === 'words') {
    // English library part G (Q14d): chars: only books counted in characters, words: only books
    // counted in words (their own language is in the user's wordCountLanguages).
    const words = term.type === 'words';
    const column = words ? 'b.word_count' : 'b.char_count';
    const range = charsSql(term.min, term.max, column);
    const unit = {
      sql: `${words ? '' : 'NOT '}${wordBookSql()}`,
      params: [userId, userId],
    };
    // A book without a count is never included, negated or not.
    return term.negated
      ? {
          sql: `(${column} IS NOT NULL AND ${unit.sql} AND NOT ${range.sql})`,
          params: [...unit.params, ...range.params],
        }
      : { sql: `(${unit.sql} AND ${range.sql})`, params: [...unit.params, ...range.params] };
  }
  if (term.type === 'level') {
    const range = charsSql(term.min, term.max, 'b.natively_level');
    // A book without a level is never included, negated or not.
    return term.negated
      ? { sql: `(b.natively_level IS NOT NULL AND NOT ${range.sql})`, params: range.params }
      : range;
  }
  if (
    term.type === 'rating' ||
    term.type === 'myrating' ||
    term.type === 'ratings' ||
    term.type === 'readers'
  ) {
    // Store ratings (migration 33): rating: the pooled stars x10, ratings: their count, readers:
    // 読書メーター's 登録数; myrating: your Calibre rating (0-10 half stars) as tenths of a star.
    const column = RANGE_COLUMNS[term.type];
    const range = charsSql(term.min, term.max, column);
    // A book without a value is never included, negated or not.
    return term.negated
      ? { sql: `(${column} IS NOT NULL AND NOT ${range.sql})`, params: range.params }
      : range;
  }
  let cond: SqlCondition;
  switch (term.type) {
    case 'any':
      cond = anySql(term.matcher);
      break;
    case 'field':
      cond = fieldSql(term.field, term.matchers, term.negated ? undefined : db);
      break;
    case 'status':
      cond = statusSql(userId, term.values);
      break;
    case 'favorite':
      cond = favoriteSql(userId, term.value);
      break;
    case 'device':
      cond = deviceSql(userId, deviceId);
      break;
    case 'deviceAudio':
      cond = deviceAudioSql(userId, deviceId);
      break;
    case 'bookmeter':
      cond = bookmeterSql(term.values);
      break;
    case 'hardcover':
      cond = hardcoverSql(term.values);
      break;
    case 'audience':
      cond = audienceSql(term.values, term.negated ? undefined : db);
      break;
    case 'lang':
      cond = langSql(term.codes, term.none, term.only);
      break;
  }
  return term.negated ? { sql: `NOT IFNULL(${cond.sql}, 0)`, params: cond.params } : cond;
}

// ---- added: days in the catalog's time zone ----------------------------------------------------

/**
 * The time zone `added:` days and the Overview's months are counted in: the Notifications time
 * zone (the one zone the server knows the user by), else the container's. Set by the catalog
 * routes (catalog-routes.ts) before each request.
 */
let zone: string = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';

export function setCatalogTimeZone(next: string): void {
  zone = next;
}

export function catalogTimeZone(): string {
  return zone;
}

function nextDayKey(day: string): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

/** Minutes the zone is ahead of UTC at `ms`. */
function zoneOffsetMinutes(ms: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(ms);
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
  const asUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'));
  return Math.round((asUtc - Math.floor(ms / 60000) * 60000) / 60000);
}

/** The moment (ms) a day (YYYY-MM-DD) starts in a time zone. */
export function zonedDayStart(day: string, timeZone: string): number {
  const utc = Date.parse(`${day}T00:00:00Z`);
  let guess = utc - zoneOffsetMinutes(utc, timeZone) * 60000;
  // Once more, for a day whose offset differs from midnight UTC's (a clock change).
  guess = utc - zoneOffsetMinutes(guess, timeZone) * 60000;
  return guess;
}

/** All terms, ANDed. */
export function querySql(
  query: ParsedQuery,
  userId: string,
  db?: Database.Database,
  deviceId: string | null = null,
  figures?: FigureTermSql,
): SqlCondition[] {
  return query.terms.map((t) => termSql(t, userId, db, deviceId, figures));
}

/**
 * In a grouped tab, the terms on the grouping field also filter the groups by name:
 * in Authors, `author:日向` lists 日向夏 and not every co-author of their books.
 */
export function groupNameSql(query: ParsedQuery, field: TextField, column: string): SqlCondition[] {
  return query.terms
    .filter(
      (t): t is Extract<QueryTerm, { type: 'field' }> => t.type === 'field' && t.field === field,
    )
    .map((t) => {
      const cond = anyMatcherSql(column, t.matchers);
      return t.negated ? { sql: `NOT IFNULL(${cond.sql}, 0)`, params: cond.params } : cond;
    });
}
