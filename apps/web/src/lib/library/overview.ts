/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { FORMAT_IDS, startedAs } from './tag-kinds';
import {
  DEFAULT_TAG_LABEL_MODE,
  TAG_TERMS,
  bookTags,
  labelView,
  termGroupName,
  type LabelCounts,
  type TagLabelMode,
  type TagTerm
} from './tag-terms';

/**
 * The Library's Overview tab (docs/design/library-overview.md): what the library holds next to
 * what you have read, counted from one list of books. Pure code, no imports but the tag labels:
 * the storage server runs it from the query bundle (`pnpm build:server-query`) in its search
 * worker, and the offline Library runs it on this device's catalog. Both pass the shared fixture
 * apps/storage-server/tests/fixtures/library-overview.json: change both together.
 *
 * Rules:
 * - Finished: status Completed or any finished read-through (Next in your series' rule).
 * - Started: a status other than Unread, or a finished read-through (an Unread book's open
 *   read-through is the empty one "Start over" makes, not a read). Reading now: status Reading.
 * - Formats and genres are stage 5's terms, either label (one tag across languages, tag-terms.ts:
 *   an English genre label on a Nonfiction book is no genre); a mixed view names them by the
 *   setting "Tag names when the view mixes languages" (`tagLabels`), a one-language view by its
 *   own label, exactly as before.
 * - A book with two format tags counts once, under the first of FORMAT_LABELS.
 * - Your level: the median Natively level of your last `levelBooks` finished books that have
 *   one (newest finished day first), at least 5 of them, rounded.
 * - Series (one library each, by folded name as the Library groups them: "?" and "？" are one
 *   series): started when a book is; caught up when every main volume here (not N.1 bonus or
 *   N.9 omnibus) is finished; partway = started, not caught up.
 * - Authors: "Unknown" (Calibre's word for no author) is left out.
 * - Months: the last 12, the current one last, in the caller's day keys (its time zone).
 */

export interface OverviewBook {
  id: string;
  library: string;
  series: string | null;
  index: number | null;
  chars: number | null;
  level: number | null;
  /** When it came into the library (ms). */
  added: number;
  tags: readonly string[];
  authors: readonly string[];
}

export interface OverviewReadThrough {
  finished: boolean;
  /** YYYY-MM-DD or null. */
  finishedOn: string | null;
  startedOn: string | null;
}

/** A book's reading facts; a book without any is unread and not started. */
export interface OverviewState {
  status: string | null;
  readThroughs: readonly OverviewReadThrough[];
}

export interface OverviewOptions {
  /** "Your level": how many recent finished books with a level it is worked out from. */
  levelBooks: number;
  now: number;
  /** YYYY-MM-DD of a moment, in the time zone months are counted in. */
  dayKey: (ms: number) => string;
  /** "Tag names when the view mixes languages" (default: both labels). */
  tagLabels?: TagLabelMode;
}

export interface OverviewRow {
  label: string;
  books: number;
  finished: number;
  /** The Library search the row's name opens. */
  query: string;
  /** The finished books counted in the row, the most recently finished first (the popup). */
  finishedIds: string[];
}

export interface OverviewMonth {
  /** YYYY-MM */
  key: string;
  added: number;
  /** Of those, the books you have opened (started) since. */
  opened: number;
  query: string;
  /** Those opened books, the most recently read first (the popup). */
  openedIds: string[];
}

export interface OverviewPartway {
  name: string;
  library: string;
  finished: number;
  total: number;
  query: string;
  /** Every book of the series, in series order (the popup). */
  bookIds: string[];
  caughtUp: boolean;
}

/** A started book's state, for the popups ("Finished 2026-11-10", "Reading since …"). */
export interface OverviewBookState {
  state: 'finished' | 'reading' | 'dropped' | 'started';
  /** The finished day, else the last day read ('' when unknown). */
  day: string;
}

export interface OverviewFormat {
  label: string;
  books: number;
  query: string;
}

export interface OverviewData {
  books: number;
  /** Text formats (and books with no format tag, label ""), then picture formats. */
  textFormats: OverviewFormat[];
  pictureFormats: OverviewFormat[];
  series: number;
  authors: number;
  /** Books with a character count, and their characters. */
  counted: number;
  chars: number;
  finished: number;
  reading: number;
  levelKnown: number;
  levels: OverviewRow[];
  yourLevel: number | null;
  /** Index of the level row your level falls in. */
  yourBand: number | null;
  lengths: OverviewRow[];
  /** Every genre with a book, in GENRE_LABELS' order. */
  genres: OverviewRow[];
  seriesStarted: number;
  seriesPartway: number;
  seriesCaughtUp: number;
  /** Up to 5, the most recently read first. */
  partway: OverviewPartway[];
  /** Every started series (partway and caught up), the most recently read first. */
  startedSeries: OverviewPartway[];
  /** Each started book's state. */
  bookStates: Record<string, OverviewBookState>;
  months: OverviewMonth[];
  authorsByBooks: OverviewRow[];
  authorsByFinished: OverviewRow[];
  /** Characters of the books you haven't finished, and of those at your level. */
  unreadChars: number;
  unreadCharsAtLevel: number;
  /** Each finished book's last finished day (YYYY-MM-DD, '' when unknown). */
  finishedDays: Record<string, string>;
}

export const OVERVIEW_LEVEL_BANDS: readonly {
  from: number | null;
  to: number | null;
  label: string;
}[] = [
  { from: null, to: 10, label: '10 or below' },
  { from: 11, to: 15, label: '11–15' },
  { from: 16, to: 20, label: '16–20' },
  { from: 21, to: 25, label: '21–25' },
  { from: 26, to: 30, label: '26–30' },
  { from: 31, to: 35, label: '31–35' },
  { from: 36, to: null, label: '36 and up' }
];

export const OVERVIEW_LENGTH_BANDS: readonly {
  from: number | null;
  to: number | null;
  label: string;
}[] = [
  { from: null, to: 49_999, label: 'under 5万' },
  { from: 50_000, to: 99_999, label: '5万–10万' },
  { from: 100_000, to: 149_999, label: '10万–15万' },
  { from: 150_000, to: 199_999, label: '15万–20万' },
  { from: 200_000, to: 299_999, label: '20万–30万' },
  { from: 300_000, to: null, label: '30万 and up' }
];

export const PICTURE_FORMATS: readonly string[] = ['マンガ', '画像のみ'];

/** The format terms in FORMAT_LABELS' order, and the genre terms in theirs (tag-terms.ts). */
const FORMAT_TERMS: readonly TagTerm[] = FORMAT_IDS.map(
  (id) => TAG_TERMS.find((t) => t.id === id)!
);
/** Read when counted: the user's two-name genres follow the vocabulary's (tag-terms.ts). */
const genreTerms = (): readonly TagTerm[] => TAG_TERMS.filter((t) => t.kind === 'genre');
export const UNKNOWN_AUTHOR = 'Unknown';
const TOP = 10;
const PARTWAY = 5;
const MIN_LEVEL_BOOKS = 5;

function rangeQuery(field: string, from: number | null, to: number | null): string {
  if (from === null) return `${field}:<=${to}`;
  if (to === null) return `${field}:>=${from}`;
  return `${field}:${from}-${to}`;
}

/** An exact name search ("" names never reach here). */
export function exactQuery(field: string, name: string): string {
  return `${field}:="${name.replace(/"/g, '')}"`;
}

function bandOf(
  bands: readonly { from: number | null; to: number | null }[],
  value: number
): number {
  return bands.findIndex(
    (b) => (b.from === null || value >= b.from) && (b.to === null || value <= b.to)
  );
}

function isMainVolume(index: number): boolean {
  const frac = Math.round((index - Math.trunc(index)) * 1000) / 1000;
  return frac !== 0.1 && frac !== 0.9;
}

function readingFacts(state: OverviewState | undefined): {
  finished: boolean;
  started: boolean;
  reading: boolean;
  finishedOn: string;
  lastDay: string;
} {
  if (!state)
    return { finished: false, started: false, reading: false, finishedOn: '', lastDay: '' };
  let finishedOn = '';
  let lastDay = '';
  let finishedRead = false;
  const status = state.status ?? 'unread';
  for (const rt of state.readThroughs) {
    if (rt.finished) {
      finishedRead = true;
      if (rt.finishedOn && rt.finishedOn > finishedOn) finishedOn = rt.finishedOn;
    }
    // An Unread book's open read-through is Start over's empty one (planStartOver): not a read.
    if (status === 'unread' && !rt.finished) continue;
    for (const d of [rt.finishedOn, rt.startedOn]) if (d && d > lastDay) lastDay = d;
  }
  return {
    finished: status === 'completed' || finishedRead,
    // Unread with only an open read-through is not started: setting a book back to Unread
    // starts an empty read-through ("Start over", lib/sync/book-state.ts planStartOver).
    started: status !== 'unread' || finishedRead,
    reading: status === 'reading',
    finishedOn,
    lastDay
  };
}

function median(values: number[]): number {
  const s = [...values].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

/** The last 12 month keys (YYYY-MM), the current one last. */
export function lastMonths(now: number, dayKey: (ms: number) => string): string[] {
  const current = dayKey(now).slice(0, 7);
  let y = Number(current.slice(0, 4));
  let m = Number(current.slice(5, 7));
  const out: string[] = [];
  for (let i = 0; i < 12; i++) {
    out.unshift(`${y}-${String(m).padStart(2, '0')}`);
    m -= 1;
    if (m === 0) {
      m = 12;
      y -= 1;
    }
  }
  return out;
}

const byRow = (a: OverviewRow, b: OverviewRow) =>
  b.books - a.books || b.finished - a.finished || (a.label < b.label ? -1 : 1);

/** Everything the Overview tab shows, for these books. */
export function libraryOverview(
  books: readonly OverviewBook[],
  states: ReadonlyMap<string, OverviewState>,
  opts: OverviewOptions
): OverviewData {
  let noFormat = 0;
  const seriesSet = new Set<string>();
  const authorSet = new Set<string>();
  let counted = 0;
  let chars = 0;
  let finished = 0;
  let reading = 0;
  let levelKnown = 0;
  type Tally = { books: number; finished: number; finishedIds: string[] };
  const tally = (): Tally => ({ books: 0, finished: 0, finishedIds: [] });
  const count = (t: Tally, id: string, done: boolean) => {
    t.books += 1;
    if (done) {
      t.finished += 1;
      t.finishedIds.push(id);
    }
  };
  const levels = OVERVIEW_LEVEL_BANDS.map(tally);
  const lengths = OVERVIEW_LENGTH_BANDS.map(tally);
  const genres = new Map<string, Tally>();
  const authors = new Map<string, Tally>();
  const finishedDays: Record<string, string> = {};
  const monthKeys = lastMonths(opts.now, opts.dayKey);
  const months = new Map(
    monthKeys.map((k) => [k, { added: 0, opened: 0, openedIds: [] as string[] }])
  );
  const bookStates: Record<string, OverviewBookState> = {};
  const lastDays: Record<string, string> = {};
  const finishedLevels: { level: number; on: string }[] = [];
  const series = new Map<
    string,
    {
      name: string;
      library: string;
      started: boolean;
      lastDay: string;
      main: { index: number | null; finished: boolean }[];
      all: { id: string; index: number | null; added: number }[];
      /** Each spelling and its books: the one most books have is shown. */
      names: Map<string, number>;
    }
  >();
  const unfinished: OverviewBook[] = [];
  /** Each term's books carrying each label (the names of a mixed view). */
  const labelCounts = new Map<TagTerm, LabelCounts>();
  const formatCountOf = new Map<TagTerm, number>();

  for (const book of books) {
    const state = states.get(book.id);
    const facts = readingFacts(state);
    if (facts.started) {
      const status = state?.status ?? 'unread';
      bookStates[book.id] = facts.finished
        ? { state: 'finished', day: facts.finishedOn }
        : status === 'reading' || status === 'dropped'
          ? { state: status, day: facts.lastDay }
          : { state: 'started', day: facts.lastDay };
      lastDays[book.id] = facts.lastDay;
    }
    if (facts.finished) {
      finished += 1;
      finishedDays[book.id] = facts.finishedOn;
    } else unfinished.push(book);
    if (facts.reading) reading += 1;

    const terms = new Map<TagTerm, Set<'ja' | 'en'>>();
    for (const t of bookTags(book.tags)) {
      if (!t.term || !t.lang) continue;
      const langs = terms.get(t.term) ?? new Set();
      langs.add(t.lang);
      terms.set(t.term, langs);
    }
    for (const [term, langs] of terms) {
      const c = labelCounts.get(term) ?? { ja: 0, en: 0 };
      for (const lang of langs) c[lang] += 1;
      labelCounts.set(term, c);
    }
    const format = FORMAT_TERMS.find((f) => terms.has(f));
    if (format) formatCountOf.set(format, (formatCountOf.get(format) ?? 0) + 1);
    else noFormat += 1;

    if (book.chars !== null && book.chars > 0) {
      counted += 1;
      chars += book.chars;
      const band = bandOf(OVERVIEW_LENGTH_BANDS, book.chars);
      if (band >= 0) count(lengths[band], book.id, facts.finished);
    }
    if (book.level !== null) {
      levelKnown += 1;
      const band = bandOf(OVERVIEW_LEVEL_BANDS, book.level);
      if (band >= 0) count(levels[band], book.id, facts.finished);
      if (facts.finished) finishedLevels.push({ level: book.level, on: facts.finishedOn });
    }
    for (const term of terms.keys()) {
      if (term.kind !== 'genre') continue;
      const g = genres.get(term.id) ?? tally();
      count(g, book.id, facts.finished);
      genres.set(term.id, g);
    }
    for (const name of new Set(book.authors)) {
      authorSet.add(name);
      if (name === UNKNOWN_AUTHOR) continue;
      const a = authors.get(name) ?? tally();
      count(a, book.id, facts.finished);
      authors.set(name, a);
    }
    const month = months.get(opts.dayKey(book.added).slice(0, 7));
    if (month) {
      month.added += 1;
      if (facts.started) {
        month.opened += 1;
        month.openedIds.push(book.id);
      }
    }
    if (book.series) {
      // One series per library and folded name, as the Library groups it (a name Calibre has
      // with "?" on one volume and "？" on the next is one series).
      const key = `${book.library}\u0000${book.series.normalize('NFKC').toLowerCase()}`;
      seriesSet.add(key);
      let s = series.get(key);
      if (!s) {
        s = {
          name: book.series,
          library: book.library,
          started: false,
          lastDay: '',
          main: [],
          all: [],
          names: new Map()
        };
        series.set(key, s);
      }
      s.names.set(book.series, (s.names.get(book.series) ?? 0) + 1);
      if (facts.started) s.started = true;
      if (facts.lastDay > s.lastDay) s.lastDay = facts.lastDay;
      s.all.push({ id: book.id, index: book.index, added: book.added });
      if (book.index === null || isMainVolume(book.index))
        s.main.push({ index: book.index, finished: facts.finished });
    }
  }
  authorSet.delete(UNKNOWN_AUTHOR);

  // Each row's finished books: the most recently finished first.
  const newestFirst = (a: string, b: string) => {
    const da = finishedDays[a];
    const db = finishedDays[b];
    return da === db ? (a < b ? -1 : 1) : da > db ? -1 : 1;
  };
  for (const t of [...levels, ...lengths, ...genres.values(), ...authors.values()])
    t.finishedIds.sort(newestFirst);
  const lastReadFirst = (a: string, b: string) => {
    const da = lastDays[a] ?? '';
    const db = lastDays[b] ?? '';
    return da === db ? (a < b ? -1 : 1) : da > db ? -1 : 1;
  };
  for (const m of months.values()) m.openedIds.sort(lastReadFirst);

  // Your level.
  finishedLevels.sort((a, b) => (a.on === b.on ? 0 : a.on > b.on ? -1 : 1));
  const recent = finishedLevels.slice(0, Math.max(1, opts.levelBooks));
  const yourLevel =
    recent.length >= MIN_LEVEL_BOOKS ? Math.round(median(recent.map((r) => r.level))) : null;
  const yourBand = yourLevel === null ? null : bandOf(OVERVIEW_LEVEL_BANDS, yourLevel);

  let unreadChars = 0;
  let unreadCharsAtLevel = 0;
  for (const b of unfinished) {
    if (b.chars === null || b.chars <= 0) continue;
    unreadChars += b.chars;
    if (yourBand !== null && b.level !== null && bandOf(OVERVIEW_LEVEL_BANDS, b.level) === yourBand)
      unreadCharsAtLevel += b.chars;
  }

  // Series.
  let seriesStarted = 0;
  let seriesCaughtUp = 0;
  const startedList: (OverviewPartway & { lastDay: string })[] = [];
  for (const s of series.values()) {
    if (!s.started) continue;
    seriesStarted += 1;
    // Caught up: every main volume here finished. (Only the highest number finished counted
    // before: a series whose books all carry one number, or whose last volume you read first,
    // showed as caught up.)
    const caughtUp = s.main.length > 0 && s.main.every((v) => v.finished);
    if (caughtUp) seriesCaughtUp += 1;
    const name = [...s.names].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0][0];
    startedList.push({
      name,
      library: s.library,
      finished: s.main.filter((v) => v.finished).length,
      total: s.main.length,
      query: exactQuery('series', name),
      bookIds: [...s.all]
        .sort(
          (a, b) =>
            (a.index ?? Infinity) - (b.index ?? Infinity) ||
            a.added - b.added ||
            (a.id < b.id ? -1 : 1)
        )
        .map((v) => v.id),
      caughtUp,
      lastDay: s.lastDay
    });
  }
  startedList.sort((a, b) =>
    a.lastDay === b.lastDay ? (a.name < b.name ? -1 : 1) : a.lastDay > b.lastDay ? -1 : 1
  );

  // Names of the terms (formats and genres): the view's own label, or by the setting.
  const total: LabelCounts = { ja: 0, en: 0 };
  for (const c of labelCounts.values()) {
    total.ja += c.ja;
    total.en += c.en;
  }
  const view = labelView(total, opts.tagLabels ?? DEFAULT_TAG_LABEL_MODE);
  const nameOf = (term: TagTerm) =>
    termGroupName(term, labelCounts.get(term) ?? { ja: 0, en: 0 }, view);
  // A row's search names the term by one label (tag: finds the term through either).
  const queryOf = (term: TagTerm) => {
    const c = labelCounts.get(term) ?? { ja: 0, en: 0 };
    return exactQuery('tag', c.en > c.ja ? term.en : term.ja);
  };
  const formatRow = (term: TagTerm): OverviewFormat => ({
    label: nameOf(term),
    books: formatCountOf.get(term)!,
    query: queryOf(term)
  });
  const textFormats: OverviewFormat[] = FORMAT_TERMS.filter(
    (f) => !PICTURE_FORMATS.includes(startedAs(f.ja))
  )
    .filter((f) => (formatCountOf.get(f) ?? 0) > 0)
    .map(formatRow);
  if (noFormat > 0) textFormats.push({ label: '', books: noFormat, query: '' });
  const pictureFormats: OverviewFormat[] = FORMAT_TERMS.filter((f) =>
    PICTURE_FORMATS.includes(startedAs(f.ja))
  )
    .filter((f) => (formatCountOf.get(f) ?? 0) > 0)
    .map(formatRow);

  const authorRows = [...authors].map(([name, a]) => ({
    label: name,
    books: a.books,
    finished: a.finished,
    finishedIds: a.finishedIds,
    query: exactQuery('author', name)
  }));

  return {
    books: books.length,
    textFormats,
    pictureFormats,
    series: seriesSet.size,
    authors: authorSet.size,
    counted,
    chars,
    finished,
    reading,
    levelKnown,
    levels: OVERVIEW_LEVEL_BANDS.map((b, i) => ({
      label: b.label,
      ...levels[i],
      query: rangeQuery('level', b.from, b.to)
    })),
    yourLevel,
    yourBand: yourBand !== null && yourBand >= 0 ? yourBand : null,
    lengths: OVERVIEW_LENGTH_BANDS.map((b, i) => ({
      label: b.label,
      ...lengths[i],
      query: rangeQuery('chars', b.from, b.to)
    })),
    genres: genreTerms()
      .filter((g) => genres.has(g.id))
      .map((g) => ({
        label: nameOf(g),
        ...genres.get(g.id)!,
        query: queryOf(g)
      })),
    seriesStarted,
    seriesPartway: seriesStarted - seriesCaughtUp,
    seriesCaughtUp,
    partway: startedList
      .filter((p) => !p.caughtUp)
      .slice(0, PARTWAY)
      .map(({ lastDay: _lastDay, ...p }) => p),
    startedSeries: startedList.map(({ lastDay: _lastDay, ...p }) => p),
    bookStates,
    months: monthKeys.map((key) => ({ key, ...months.get(key)!, query: `added:${key}` })),
    authorsByBooks: [...authorRows].sort(byRow).slice(0, TOP),
    authorsByFinished: authorRows
      .filter((a) => a.finished > 0)
      .sort((a, b) => b.finished - a.finished || byRow(a, b))
      .slice(0, TOP),
    unreadChars,
    unreadCharsAtLevel,
    finishedDays
  };
}
