/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import {
  addToTotals,
  BEFORE_DEVICE_TRACKING,
  emptyTotals,
  readingSpeed,
  readThroughOfEntry,
  type StatEntry,
  type StatTotals
} from '$lib/stats/aggregate';
import { inPeriod, type StatsPeriod } from '$lib/stats/periods';
import type { ReadThrough } from '$lib/sync/book-state';

/**
 * What the Stats page shows (WP12b), from statistics entries, read-throughs and
 * what is known about each book. Pure.
 *
 * Rules (decisions.md, WP12):
 * - Filters: device (a device id or BEFORE_DEVICE_TRACKING), library, book.
 * - Reading time and speed: tracked reading only (sessions and frozen days).
 * - Characters: tracked characters, except those that belong to a manually completed
 *   read-through, which counts the book's character count instead, on its finish day
 *   (WP8a rule). Manual completions have no device, so they count only without a
 *   device filter. A completion without a finish date counts only under "All".
 * - Books completed: read-throughs finished in the period (manual ones included); they
 *   have no device, so a device filter doesn't narrow them.
 */

export interface StatsBookInfo {
  title: string;
  libraryId: string | null;
  /** Removed from Calibre (or its upload source gone): reading stays. */
  missing: boolean;
  /** The catalog's character count (for manual completions). */
  charCount: number | null;
  /** WP12d: absolute cover thumbnail URL from the catalog (for the Stats image). */
  thumbnail?: string | null;
  /**
   * English library part G: the book counts in words: its words ÷ characters (Q14b: words read
   * = characters read × this). Absent or null: the book counts in characters, as before.
   */
  wordRatio?: number | null;
  /** The book's word count (for manual completions of a word book). */
  wordCount?: number | null;
}

/**
 * English library part G: reading of books counted in words, kept apart from characters (Stats
 * keeps the two units apart; the user's answer of 2026-12-03). Fractional until shown.
 */
export interface WordTotals {
  words: number;
  /** Time and words the word speed is computed from (no completions). */
  speedSeconds: number;
  speedWords: number;
}

export function emptyWordTotals(): WordTotals {
  return { words: 0, speedSeconds: 0, speedWords: 0 };
}

/** Words per minute (rounded); 0 without time. */
export function wordSpeed(totals: WordTotals): number {
  return totals.speedSeconds > 0 ? Math.round((60 * totals.speedWords) / totals.speedSeconds) : 0;
}

/**
 * Picture reader (docs/design/picture-reader.md section 7): reading counted in pages, kept
 * apart from characters and words. `chars` is the text of those pages, where a book has any.
 */
export interface PageTotals {
  pages: number;
  chars: number;
  /** Time and pages the pages an hour are computed from (no completions). */
  speedSeconds: number;
  speedPages: number;
  /**
   * Time read on pages whose text is known, and the characters of the sessions that have such
   * time: what the characters an hour of picture books are computed from (package 5).
   */
  textSeconds: number;
  textChars: number;
}

export function emptyPageTotals(): PageTotals {
  return { pages: 0, chars: 0, speedSeconds: 0, speedPages: 0, textSeconds: 0, textChars: 0 };
}

/**
 * Characters an hour of picture books (rounded): the text of their pages over the time read on
 * pages whose text is known. 0 without such time. Never mixed with the speed of text books.
 */
export function pageCharSpeed(totals: PageTotals): number {
  return totals.textSeconds > 0 ? Math.round((3600 * totals.textChars) / totals.textSeconds) : 0;
}

/** Pages an hour (rounded); 0 without time. */
export function pageSpeed(totals: PageTotals): number {
  return totals.speedSeconds > 0 ? Math.round((3600 * totals.speedPages) / totals.speedSeconds) : 0;
}

function addPages(totals: PageTotals, entry: StatEntry): void {
  if (entry.excluded || entry.pages === undefined) return;
  totals.pages += entry.pages;
  totals.chars += entry.chars;
  if (entry.source !== 'completion') {
    totals.speedSeconds += entry.seconds;
    totals.speedPages += entry.pages;
    if (entry.textSeconds) {
      totals.textSeconds += entry.textSeconds;
      totals.textChars += entry.chars;
    }
  }
}

export interface StatsFilter {
  device: string | null;
  library: string | null;
  book: string | null;
}

export interface StatsViewInput {
  entries: StatEntry[];
  readThroughs: Map<string, ReadThrough[]>;
  books: Map<string, StatsBookInfo>;
  filter: StatsFilter;
  period: StatsPeriod;
}

export interface StatsSummary {
  seconds: number;
  chars: number;
  speed: number;
  lookups: number;
  booksCompleted: number;
  daysRead: number;
  /** Characters from manual completions included in `chars`. */
  manualChars: number;
  /**
   * English library part G: only when the filtered reading has books counted in words. Then
   * `chars` and `speed` are the character books' alone (time stays every book's), and these are
   * the word books' words (manual completions included), words per minute and manual words.
   */
  words?: number;
  wordSpeed?: number;
  manualWords?: number;
  /** The word books' reading time (seconds; part of `seconds`). */
  wordSeconds?: number;
  /**
   * Picture reader: only when the filtered reading has sessions read there. Their pages,
   * pages an hour, reading time (seconds; part of `seconds`) and the characters of their
   * pages' text (never part of `chars` or `speed`).
   */
  pages?: number;
  pageSpeed?: number;
  pageSeconds?: number;
  pageChars?: number;
  /** Their characters an hour: only when some of it was read on pages whose text is known. */
  pageCharSpeed?: number;
}

export interface StatsBookRow {
  bookId: string;
  title: string;
  missing: boolean;
  seconds: number;
  chars: number;
  speed: number;
  lookups: number;
  /** Finished in the period (any kind of completion). */
  completed: boolean;
  /** Of which marked completed by hand (characters only). */
  manual: boolean;
  /** English library part G: a book counted in words: its words read and words per minute. */
  words?: number;
  wordSpeed?: number;
  /** Picture reader: a book read there: its pages, pages an hour and page-text characters. */
  pages?: number;
  pageSpeed?: number;
  pageChars?: number;
  /** Its characters an hour, when it was read on pages whose text is known. */
  pageCharSpeed?: number;
}

export interface StatsDayRow {
  day: string;
  totals: StatTotals;
  /** English library part G: the day's words, only when a book counted in words was read. */
  words?: WordTotals;
  /** Picture reader: the day's pages, only when something was read there. */
  pages?: PageTotals;
  /** Every entry of the day (excluded sessions too, so they can be restored), in time order. */
  entries: StatEntry[];
}

export interface HeatmapRow {
  title: string;
  dateKey: string;
  readingTime: number;
  charactersRead: number;
  /** English library part G: a book counted in words (then charactersRead stays 0). */
  wordsRead?: number;
  /** Picture reader: pages read there (their time is in readingTime, no characters). */
  pagesRead?: number;
}

export interface StatsView {
  summary: StatsSummary;
  books: StatsBookRow[];
  days: StatsDayRow[];
  /** Per-day totals over all time for the heatmap (filters applied, period not). */
  heatmapDays: Map<string, StatTotals>;
  /** English library part G: per-day words over all time, only days with word reading. */
  heatmapWords: Map<string, WordTotals>;
  /** Picture reader: per-day pages over all time, only days with reading there. */
  heatmapPages: Map<string, PageTotals>;
  /** The heatmap's input: one row per book and day (filters applied, all time), by date. */
  heatmapRows: HeatmapRow[];
}

export function unknownBookTitle(bookId: string): string {
  return `Unknown book (${bookId.slice(0, 8)})`;
}

function bookInfo(books: Map<string, StatsBookInfo>, bookId: string): StatsBookInfo {
  return (
    books.get(bookId) ?? {
      title: unknownBookTitle(bookId),
      libraryId: null,
      missing: false,
      charCount: null
    }
  );
}

function passesBookFilters(bookId: string, input: StatsViewInput): boolean {
  const { filter, books } = input;
  if (filter.book && bookId !== filter.book) return false;
  if (filter.library && books.get(bookId)?.libraryId !== filter.library) return false;
  return true;
}

export function passesFilter(entry: StatEntry, input: StatsViewInput): boolean {
  if (input.filter.device && entry.deviceId !== input.filter.device) return false;
  return passesBookFilters(entry.bookId, input);
}

/** Whether the entry's characters are replaced by a manual completion of its read-through. */
function inManualCompletion(entry: StatEntry, readThroughs: Map<string, ReadThrough[]>): boolean {
  const rts = readThroughs.get(entry.bookId);
  if (!rts?.length) return false;
  const rt = readThroughOfEntry(rts, entry);
  return !!rt?.finished && rt.manual;
}

/** The book's words ÷ characters when it counts in words, else null. */
function ratioOf(books: Map<string, StatsBookInfo>, bookId: string): number | null {
  const r = books.get(bookId)?.wordRatio;
  return typeof r === 'number' && r > 0 ? r : null;
}

/**
 * Totals of entries, with the manual-completion rule on characters. An entry of a book counted
 * in words (`ratio`) adds its time and lookups to `totals` and its words to `words` only, so the
 * characters and the character speed stay the character books' (English library part G).
 */
function addCounted(
  totals: StatTotals,
  entry: StatEntry,
  readThroughs: Map<string, ReadThrough[]>,
  ratio: number | null = null,
  words?: () => WordTotals
): void {
  if (entry.excluded) return;
  const e = inManualCompletion(entry, readThroughs) ? { ...entry, chars: 0 } : entry;
  // A picture reader session counts in pages whatever its book's unit (aggregate.ts).
  if (ratio === null || e.pages !== undefined) {
    addToTotals(totals, e);
    return;
  }
  totals.entries += 1;
  totals.lookups += e.lookups;
  const w = words?.();
  if (w) w.words += e.chars * ratio;
  if (e.source !== 'completion') {
    totals.seconds += e.seconds;
    if (w) {
      w.speedSeconds += e.seconds;
      w.speedWords += e.chars * ratio;
    }
  }
}

const byTime = (a: StatEntry, b: StatEntry) =>
  (a.startedAt ?? 0) - (b.startedAt ?? 0) || a.id.localeCompare(b.id);

export function buildStatsView(input: StatsViewInput): StatsView {
  const { entries, readThroughs, books, filter, period } = input;
  const filtered = entries.filter((e) => passesFilter(e, input));
  const heatmapDays = new Map<string, StatTotals>();
  const heatmapRowMap = new Map<string, HeatmapRow>();
  const dayMap = new Map<string, StatsDayRow>();
  const bookMap = new Map<
    string,
    StatsBookRow & { totals: StatTotals; wordTotals: WordTotals; pageTotals: PageTotals | null }
  >();
  // Picture reader: pages, apart (only shown when there are any).
  const heatmapPages = new Map<string, PageTotals>();
  let pageSummary: PageTotals | null = null;
  const summary = emptyTotals();
  // English library part G: books counted in words, apart (only shown when there are any).
  const heatmapWords = new Map<string, WordTotals>();
  const heatWordsOf = (day: string) => {
    let w = heatmapWords.get(day);
    if (!w) heatmapWords.set(day, (w = emptyWordTotals()));
    return w;
  };
  const wordSummary = emptyWordTotals();
  let anyWords = false;
  const summaryWords = () => {
    anyWords = true;
    return wordSummary;
  };

  const bookRow = (bookId: string) => {
    let row = bookMap.get(bookId);
    if (!row) {
      const info = bookInfo(books, bookId);
      row = {
        bookId,
        title: info.title,
        missing: info.missing,
        seconds: 0,
        chars: 0,
        speed: 0,
        lookups: 0,
        completed: false,
        manual: false,
        totals: emptyTotals(),
        wordTotals: emptyWordTotals(),
        pageTotals: null
      };
      bookMap.set(bookId, row);
    }
    return row;
  };

  for (const entry of filtered) {
    const ratio = ratioOf(books, entry.bookId);
    let heat = heatmapDays.get(entry.day);
    if (!heat) heatmapDays.set(entry.day, (heat = emptyTotals()));
    addCounted(heat, entry, readThroughs, ratio, () => heatWordsOf(entry.day));
    const paged = entry.pages !== undefined && !entry.excluded;
    if (paged) {
      let heatPages = heatmapPages.get(entry.day);
      if (!heatPages) heatmapPages.set(entry.day, (heatPages = emptyPageTotals()));
      addPages(heatPages, entry);
    }
    if (!entry.excluded) {
      const key = `${entry.bookId}|${entry.day}`;
      let row = heatmapRowMap.get(key);
      if (!row) {
        row = {
          title: bookInfo(books, entry.bookId).title,
          dateKey: entry.day,
          readingTime: 0,
          charactersRead: 0
        };
        heatmapRowMap.set(key, row);
      }
      if (entry.source !== 'completion') row.readingTime += entry.seconds;
      if (entry.pages !== undefined) {
        row.pagesRead = (row.pagesRead ?? 0) + entry.pages;
      } else if (!inManualCompletion(entry, readThroughs)) {
        if (ratio === null) row.charactersRead += entry.chars;
        else row.wordsRead = (row.wordsRead ?? 0) + entry.chars * ratio;
      }
    }

    if (!inPeriod(entry.day, period)) continue;
    let day = dayMap.get(entry.day);
    if (!day) dayMap.set(entry.day, (day = { day: entry.day, totals: emptyTotals(), entries: [] }));
    day.entries.push(entry);
    const dayRow = day;
    addCounted(day.totals, entry, readThroughs, ratio, () => (dayRow.words ??= emptyWordTotals()));
    addCounted(summary, entry, readThroughs, ratio, summaryWords);
    if (paged) {
      addPages((dayRow.pages ??= emptyPageTotals()), entry);
      addPages((pageSummary ??= emptyPageTotals()), entry);
    }
    if (!entry.excluded) {
      const row = bookRow(entry.bookId);
      addCounted(row.totals, entry, readThroughs, ratio, () => row.wordTotals);
      if (paged) addPages((row.pageTotals ??= emptyPageTotals()), entry);
    }
  }

  // Completions (read-throughs have no device).
  let booksCompleted = 0;
  let manualChars = 0;
  let manualWords = 0;
  /** A manual completion of a book counted in words adds the book's words (Q14b). */
  const manualWordsOf = (bookId: string, rt: ReadThrough, ratio: number) => {
    const info = bookInfo(books, bookId);
    if (rt.charCount === undefined || rt.charCount === null) {
      if (typeof info.wordCount === 'number') return info.wordCount;
    }
    return (rt.charCount ?? info.charCount ?? 0) * ratio;
  };
  for (const [bookId, rts] of readThroughs) {
    if (!passesBookFilters(bookId, input)) continue;
    for (const rt of rts) {
      if (!rt.finished) continue;
      const counts = rt.finishedOn ? inPeriod(rt.finishedOn, period) : period.kind === 'all';
      if (!counts) continue;
      booksCompleted += 1;
      const row = bookRow(bookId);
      row.completed = true;
      if (rt.manual) {
        row.manual = true;
        const ratio = ratioOf(books, bookId);
        if (!filter.device && ratio !== null) {
          const words = manualWordsOf(bookId, rt, ratio);
          manualWords += words;
          anyWords = true;
          row.wordTotals.words += words;
          if (rt.finishedOn) {
            heatWordsOf(rt.finishedOn).words += words;
            let day = dayMap.get(rt.finishedOn);
            if (!day) {
              day = { day: rt.finishedOn, totals: emptyTotals(), entries: [] };
              dayMap.set(rt.finishedOn, day);
            }
            (day.words ??= emptyWordTotals()).words += words;
          }
        } else if (!filter.device) {
          const chars = rt.charCount ?? bookInfo(books, bookId).charCount ?? 0;
          manualChars += chars;
          row.totals.chars += chars;
          if (rt.finishedOn) {
            let heat = heatmapDays.get(rt.finishedOn);
            if (!heat) heatmapDays.set(rt.finishedOn, (heat = emptyTotals()));
            heat.chars += chars;
            let day = dayMap.get(rt.finishedOn);
            if (!day) {
              day = { day: rt.finishedOn, totals: emptyTotals(), entries: [] };
              dayMap.set(rt.finishedOn, day);
            }
            day.totals.chars += chars;
          }
        }
      }
    }
  }
  // Manual completions in earlier periods still add their characters to the heatmap.
  if (!filter.device) {
    for (const [bookId, rts] of readThroughs) {
      if (!passesBookFilters(bookId, input)) continue;
      for (const rt of rts) {
        if (!rt.finished || !rt.manual || !rt.finishedOn || inPeriod(rt.finishedOn, period)) {
          continue;
        }
        const ratio = ratioOf(books, bookId);
        if (ratio !== null) {
          heatWordsOf(rt.finishedOn).words += manualWordsOf(bookId, rt, ratio);
          continue;
        }
        let heat = heatmapDays.get(rt.finishedOn);
        if (!heat) heatmapDays.set(rt.finishedOn, (heat = emptyTotals()));
        heat.chars += rt.charCount ?? bookInfo(books, bookId).charCount ?? 0;
      }
    }
  }

  const days = [...dayMap.values()]
    .map((d) => ({ ...d, entries: d.entries.sort(byTime) }))
    .sort((a, b) => (a.day < b.day ? 1 : a.day > b.day ? -1 : 0));
  // A day counts as read when something was tracked (a manual completion alone isn't reading).
  const daysRead = days.filter((d) =>
    d.entries.some((e) => !e.excluded && (e.seconds > 0 || e.chars > 0 || (e.pages ?? 0) > 0))
  ).length;

  const bookRows = [...bookMap.values()]
    .map(({ totals, wordTotals, pageTotals, ...row }) => ({
      ...row,
      seconds: totals.seconds,
      chars: totals.chars,
      speed: readingSpeed(totals),
      lookups: totals.lookups,
      ...(ratioOf(books, row.bookId) !== null
        ? { words: Math.round(wordTotals.words), wordSpeed: wordSpeed(wordTotals) }
        : {}),
      ...(pageTotals
        ? {
            pages: pageTotals.pages,
            pageSpeed: pageSpeed(pageTotals),
            pageChars: pageTotals.chars,
            ...(pageTotals.textSeconds > 0 ? { pageCharSpeed: pageCharSpeed(pageTotals) } : {})
          }
        : {})
    }))
    .filter(
      (row) =>
        row.seconds > 0 ||
        row.chars > 0 ||
        !!row.words ||
        !!row.pages ||
        row.completed ||
        row.lookups > 0
    )
    .sort((a, b) => b.seconds - a.seconds || b.chars - a.chars || a.title.localeCompare(b.title));

  return {
    summary: {
      seconds: summary.seconds,
      chars: summary.chars + manualChars,
      speed: readingSpeed(summary),
      lookups: summary.lookups,
      booksCompleted,
      daysRead,
      manualChars,
      ...(anyWords
        ? {
            words: Math.round(wordSummary.words + manualWords),
            wordSpeed: wordSpeed(wordSummary),
            manualWords: Math.round(manualWords),
            wordSeconds: wordSummary.speedSeconds
          }
        : {}),
      ...pageSummaryFields(pageSummary)
    },
    books: bookRows,
    days,
    heatmapDays,
    heatmapWords,
    heatmapPages,
    heatmapRows: [...heatmapRowMap.values()].sort((a, b) =>
      a.dateKey < b.dateKey ? -1 : a.dateKey > b.dateKey ? 1 : 0
    )
  };
}

function pageSummaryFields(
  totals: PageTotals | null
): Pick<StatsSummary, 'pages' | 'pageSpeed' | 'pageSeconds' | 'pageChars' | 'pageCharSpeed'> {
  if (!totals) return {};
  return {
    pages: totals.pages,
    pageSpeed: pageSpeed(totals),
    pageSeconds: totals.speedSeconds,
    pageChars: totals.chars,
    ...(totals.textSeconds > 0 ? { pageCharSpeed: pageCharSpeed(totals) } : {})
  };
}

/** Devices that recorded something, newest-named first; "before device tracking" last. */
export function devicesIn(
  entries: StatEntry[],
  names: Map<string, string>
): { id: string; name: string }[] {
  const ids = new Set(entries.map((e) => e.deviceId));
  const out = [...ids]
    .filter((id) => id !== BEFORE_DEVICE_TRACKING)
    .map((id) => ({ id, name: names.get(id) ?? `Device ${id.slice(0, 4)}` }))
    .sort((a, b) => a.name.localeCompare(b.name));
  if (ids.has(BEFORE_DEVICE_TRACKING)) {
    out.push({ id: BEFORE_DEVICE_TRACKING, name: 'Before device tracking' });
  }
  return out;
}

/**
 * Lines in the TMW log format, one per book, for the period's characters or minutes:
 * `.log reading 12345 <title>` / `.log readtime 42 <title>`.
 */
export function tmwLog(
  view: StatsView,
  periodText: string,
  what: 'chars' | 'minutes'
): string | null {
  const lines = [`Reading Data for ${periodText}`, ''];
  for (const row of view.books) {
    // English library part G: `.log reading` is characters, so it lists character books only.
    if (what === 'chars' && row.words !== undefined) continue;
    const value = what === 'chars' ? row.chars : Math.floor(row.seconds / 60);
    if (value)
      lines.push(`.log ${what === 'chars' ? 'reading' : 'readtime'} ${value} ${row.title}`);
  }
  return lines.length > 2 ? lines.join('\n') : null;
}
