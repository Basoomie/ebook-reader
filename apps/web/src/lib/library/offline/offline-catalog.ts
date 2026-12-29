/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { BUILTIN_COLLECTIONS } from '$lib/collections/builtins';
import type { Collection, CollectionItem } from '$lib/collections/collections';
import {
  LibraryApiError,
  type BookListQuery,
  type GroupListQuery,
  type NameListQuery,
  type RequestOptions
} from '$lib/library/api';
import { parseQuery, type ParsedQuery, type TextField } from '$lib/library/query/parse';
import { MAX_SUGGESTIONS, rankNames, type NameCount } from '$lib/library/query/suggest';
import { panelLabel, panelPicks, withoutPanel } from '$lib/library/query/filter-panel';
import {
  FacetIndex,
  facetCounts,
  facetGroups,
  facetTotals,
  newBits,
  setBit,
  type FacetAnswer
} from '$lib/library/facets';
import type { BookSortKey, GroupSortKey, ServerSort } from '$lib/library/sort';
import type {
  CatalogBook,
  CatalogBookDetail,
  CatalogGroup,
  CatalogGroupPage,
  CatalogLibrary,
  CatalogPage,
  CollectionCardData,
  GroupBy,
  GroupTile
} from '$lib/library/types';
import type { BookState } from '$lib/sync/book-state';
import { isTextless, unitOfLanguage, type CountUnit } from '$lib/library/count-unit';
import type { LocalRecord } from '$lib/sync/sync-db';
import { summaryOf } from './copies';
import { fieldNames, groupNameMatches, matchesQuery, type MatchContext } from './match';
import {
  codedNumbering,
  hideRecordId,
  nextInSeries,
  nextStateOf,
  type NextEntry
} from '../next-in-series';
import {
  bookTags,
  labelView,
  queryLabelLang,
  TAG_TERMS,
  formerNames,
  termById,
  termGroupName,
  termOfGroupName,
  type LabelCounts
} from '../tag-terms';
import { tagLabelsMixed$ } from '../tag-terms-settings';
import { figureSortValue, figureTermValue, type SeriesFigure } from '../series-figures';
import { keptRulesNow } from '../series-figures-settings';
import { scoreParamsNow } from '../store-ratings';
import {
  authorFiguresOf,
  bookSeriesFigure,
  groupFigureOf,
  offlineFigures,
  type OfflineFigures
} from './figures';
import {
  bookComparator,
  DEFAULT_SORT,
  groupComparator,
  newestFirst,
  seriesOrder,
  volumeOrder,
  type CompletedAt
} from './sort';

/**
 * The offline Library (Season 2 §2): the same answers as the server's catalog API
 * (LibraryApi's libraries, books, count, groups, lookup, book and collectionCards), computed
 * on the device from the books this device stores, so the Library, Collections and Home
 * pages run their loading code unchanged against it when the server can't be reached.
 *
 * Mirrors apps/storage-server/src/catalog/queries.ts, groups.ts and collections/cards.ts:
 * lists hide books missing from Calibre (lookup can include them), a library filter,
 * searches (match.ts), sorts (sort.ts), paging (here by offset), and group and collection
 * cards with the server's collage order. Every number counts only this device's books
 * (decided: offline the Library is limited to the books on this device).
 */

export interface OfflineData {
  /** This device's library books (offline copies, or a stand-in made from the link). */
  books: CatalogBookDetail[];
  libraries: CatalogLibrary[];
  states: ReadonlyMap<string, BookState>;
  /** Every position record (all devices), for the collage's "opened" books. */
  positions: readonly LocalRecord[];
  collections: readonly Collection[];
  items: ReadonlyMap<string, CollectionItem[]>;
  /**
   * Season 2 Phase 9: the books whose audio is downloaded here (on:audio; only books on
   * this device count, as on the server).
   */
  audioOnDevice?: ReadonlySet<string>;
  /**
   * Next in your series: the ids of the hidden series' records, and the two settings
   * (absent = the defaults: on, bonus books not offered).
   */
  nextHidden?: ReadonlySet<string>;
  nextOn?: boolean;
  nextBonus?: boolean;
  /** Bookmeter sync: the 読書メーター lists each book is on (bookmeter:). */
  bookmeterLists?: ReadonlyMap<string, ReadonlySet<string>>;
  /** The best (newest) place of each book on a 読みたい本 list: 読書メーター order. */
  bookmeterWishRank?: ReadonlyMap<string, number>;
  /** Hardcover shelf sync: the Hardcover shelves each book is on (hardcover:). */
  hardcoverLists?: ReadonlyMap<string, ReadonlySet<string>>;
  /** English library part G: the wordCountLanguages setting (absent = the default, English). */
  wordLanguages?: readonly string[];
  /** The setting "Books with no known language" (absent = the default, Japanese). */
  unknownLanguage?: string;
}

/**
 * A group's lengths, as the server's groups.ts addCount: the character books' counts in `chars`,
 * the word books' (English library part G) apart in `words`, only when the group has any.
 */
export function groupLengths(
  books: readonly CatalogBook[],
  unitOf: (book: CatalogBook) => CountUnit
): Pick<CatalogGroup, 'chars' | 'words'> {
  const chars = { total: 0, counted: 0, pending: 0, failed: 0 };
  let words: typeof chars | null = null;
  for (const b of books) {
    const status = b.charCountStatus ?? 'pending';
    if (unitOf(b) === 'chars') {
      chars.total += b.charCount ?? 0;
      chars[status === 'counted' ? 'counted' : status === 'error' ? 'failed' : 'pending'] += 1;
      continue;
    }
    words ??= { total: 0, counted: 0, pending: 0, failed: 0 };
    words.total += b.wordCount ?? 0;
    if (status === 'counted' && b.wordCount != null) words.counted += 1;
    else if (status === 'error') words.failed += 1;
    else words.pending += 1;
  }
  return words ? { chars, words } : { chars };
}

/** The unit each stored book counts in, as the server's: its own language and the settings. */
export function offlineUnitOf(data: OfflineData): (book: CatalogBook) => CountUnit {
  const words = data.wordLanguages ?? ['en'];
  return (book) => {
    // A picture book has no words: its length was read off its pages, or it has next to none.
    if (book.charCountEstimated || isTextless(book.charCount)) return 'chars';
    // A copy stored before the server sent languages keeps the unit it was stored with.
    if (book.language === undefined) return book.countUnit ?? 'chars';
    return unitOfLanguage(book.language ?? data.unknownLanguage ?? 'ja', words);
  };
}

/** Next in your series of one read of the device's data (computed once per read). */
const nextCache = new WeakMap<OfflineData, NextEntry[]>();

/** The next volumes among this device's books, newest finished series first. */
export function offlineNext(data: OfflineData): NextEntry[] {
  let entries = nextCache.get(data);
  if (!entries) {
    const coded = new Map(data.libraries.map((l) => [l.id, codedNumbering(l.language)]));
    entries =
      data.nextOn === false
        ? []
        : nextInSeries(
            data.books.map((b) => ({
              id: b.id,
              libraryId: b.libraryId,
              series: b.series,
              addedAt: b.addedAt,
              visible: !b.missing,
              coded: coded.get(b.libraryId) ?? true
            })),
            (id) => nextStateOf(data.states.get(id)),
            {
              bonus: data.nextBonus === true,
              hidden: (lib, name) => data.nextHidden?.has(hideRecordId(lib, name)) ?? false
            }
          );
    nextCache.set(data, entries);
  }
  return entries;
}

/** Date completed: the latest finished read-through's day as seconds (UTC), else null. */
function completedAtOf(state: BookState | undefined): number | null {
  let best: string | null = null;
  for (const rt of state?.readThroughs ?? []) {
    if (rt.finished && rt.finishedOn && (best === null || rt.finishedOn > best))
      best = rt.finishedOn;
  }
  return best === null ? null : Date.parse(`${best}T00:00:00Z`) / 1000;
}

/** The day a computed sort reads (offline/sort.ts CompletedAt), from this device's data. */
function dayOfSort(data: OfflineData, key: BookSortKey): CompletedAt | undefined {
  if (key === 'completed') return (id) => completedAtOf(data.states.get(id));
  if (key === 'wish') return (id) => data.bookmeterWishRank?.get(id) ?? null;
  if (key !== 'finished') return undefined;
  // Series last finished: the Home row's day (only the next volumes have one; status:next).
  const days = new Map<string, number>();
  for (const e of offlineNext(data)) if (e.finishedAt > 0) days.set(e.bookId, e.finishedAt / 1000);
  return (id) => days.get(id) ?? null;
}

const NO_LISTS: ReadonlySet<string> = new Set();

const DEFAULT_PAGE_SIZE = 50;
const MAX_PAGE_SIZE = 200;
const MAX_LOOKUP_IDS = 200;
const TILE_COUNT = 4;
/** Candidates per group card, so a card can leave out series earlier cards show. */
const TILE_POOL = 12;

/**
 * Each group card's four tiles in page order (groups.ts tileSpreader): candidates whose
 * series (or book, without one) no earlier card shows, then the ones already shown.
 */
export function tileSpreader(): (candidates: readonly CatalogBook[]) => CatalogBook[] {
  const shown = new Set<string>();
  const keyOf = (b: CatalogBook) => (b.series ? `s${b.series.name}` : `b${b.id}`);
  return (candidates) => {
    const picked = [
      ...candidates.filter((b) => !shown.has(keyOf(b))),
      ...candidates.filter((b) => shown.has(keyOf(b)))
    ].slice(0, TILE_COUNT);
    picked.forEach((b) => shown.add(keyOf(b)));
    return picked;
  };
}
const TILE_SCAN = 60;

const BOOK_SORTS: BookSortKey[] = [
  'added',
  'title',
  'author',
  'chars',
  'published',
  'level',
  'rating',
  'ratings',
  'readers',
  'completed',
  'finished',
  'wish'
];
const GROUP_SORTS: GroupSortKey[] = [
  'newest',
  'name',
  'count',
  'rating',
  'ratings',
  'readers',
  'kept'
];
const FIGURE_SORTS: readonly GroupSortKey[] = ['rating', 'ratings', 'readers', 'kept'];

const FIELD: Record<GroupBy, TextField> = { series: 'series', author: 'author', tag: 'tag' };

function parseOrThrow(text: string | undefined): ParsedQuery {
  if (!text) return { terms: [] };
  const result = parseQuery(text);
  if (!result.ok) {
    throw new LibraryApiError('server', result.error.message, 422, 'invalid_query', {
      start: result.error.start,
      end: result.error.end
    });
  }
  return result.query;
}

function checkAborted(options?: RequestOptions) {
  if (options?.signal?.aborted) throw new LibraryApiError('aborted', 'Cancelled');
}

function page<T>(all: T[], cursor: string | undefined, limit: number | undefined) {
  const match = cursor ? /^o(\d+)$/.exec(cursor) : null;
  const start = match ? Number(match[1]) : 0;
  const size = Math.min(Math.max(1, limit ?? DEFAULT_PAGE_SIZE), MAX_PAGE_SIZE);
  return {
    items: all.slice(start, start + size),
    nextCursor: start + size < all.length ? `o${start + size}` : null
  };
}

/** As the server's tileOfSummary (catalog/groups.ts). */
function tileOf(book: CatalogBook): GroupTile {
  return {
    bookId: book.id,
    thumbnail: book.thumbnail,
    tags: book.tags,
    title: book.title,
    authors: [...new Set(book.authors.map((a) => a.name))],
    illustrators: [...new Set(book.illustrators ?? [])],
    series: book.series?.name ?? null,
    charCount: book.charCount
  };
}

/** Book ids with a live position record, most recently saved first (any device). */
export function openedOrder(positions: readonly LocalRecord[]): string[] {
  const latest = new Map<string, number>();
  for (const p of positions) {
    if (p.kind !== 'position' || p.deletedAt !== null || !p.bookId) continue;
    latest.set(p.bookId, Math.max(latest.get(p.bookId) ?? -Infinity, p.updatedAt));
  }
  return [...latest.entries()].sort((a, b) => b[1] - a[1]).map(([id]) => id);
}

/**
 * Up to four book ids in the decided collage order (groups.ts pickCollage, cards.ts
 * collageFromMembers): opened books (most recent first), then one lowest-index volume per
 * series among the 60 newest, newest series first, then the newest books. Group cards
 * (authors, tags, "No series") pass no opened books, as the server.
 */
export function collage(
  members: readonly CatalogBook[],
  opened: readonly string[],
  count = TILE_COUNT
): string[] {
  const byId = new Map(members.map((m) => [m.id, m]));
  const picked: string[] = [];
  const seriesShown = new Set<string>();
  const add = (m: CatalogBook) => {
    if (picked.length >= count || picked.includes(m.id)) return;
    picked.push(m.id);
    if (m.series) seriesShown.add(m.series.name);
  };
  for (const id of opened) {
    if (picked.length >= count) return picked;
    const m = byId.get(id);
    if (m) add(m);
  }
  if (picked.length >= count) return picked;
  const firstOf = new Map<string, CatalogBook>();
  for (const m of members) {
    if (!m.series) continue;
    const best = firstOf.get(m.series.name);
    if (!best || volumeOrder(m, best) < 0) firstOf.set(m.series.name, m);
  }
  const newest = [...members].sort(newestFirst).slice(0, TILE_SCAN);
  for (const m of newest) {
    if (picked.length >= count) break;
    if (!m.series || seriesShown.has(m.series.name)) continue;
    seriesShown.add(m.series.name);
    const first = firstOf.get(m.series.name);
    if (first) add(first);
  }
  for (const m of newest) add(m);
  return picked;
}

function groupKeys(book: CatalogBook, by: GroupBy): (string | null)[] {
  if (by === 'series') return [book.series?.name ?? null];
  if (by === 'tag') return [...new Set(bookTags(book.tags).map(tagKeyOf))];
  return fieldNames(book, FIELD[by]);
}

/**
 * One tag across languages (tag-terms.ts; the server's catalog/tag-groups.ts): a tag's group key,
 * `t:<term id>` for a stage-5 term (either label), `p:<label>` for a guarded label's own group,
 * `n:<name>` for any other tag.
 */
function tagKeyOf(t: { tag: string; term: { id: string } | null; plain: boolean }): string {
  return t.term ? `t:${t.term.id}` : `${t.plain ? 'p' : 'n'}:${t.tag}`;
}

/** The key of the tag group a link names (`plain`: a guarded label's own group). */
function tagKeyOfGroup(name: string, plain: boolean | undefined): string {
  if (!plain) {
    const term = termOfGroupName(name);
    if (term) return `t:${term.id}`;
    return `n:${name}`;
  }
  return `p:${name}`;
}

/**
 * Does a group (by its key) match the search's own field terms (groupNameMatches)? A term's group
 * by either label (as the server's Tags tab).
 */
function tagKeyMatches(key: string, query: ParsedQuery, field: TextField): boolean {
  if (field !== 'tag') return groupNameMatches(key, query, field);
  const name = key.slice(2);
  const term = key.startsWith('t:') ? termById(name) : undefined;
  if (!term) return groupNameMatches(name, query, field);
  return query.terms.every((t) => {
    if (t.type !== 'field' || t.field !== field) return true;
    const one: ParsedQuery = { terms: [{ ...t, negated: false }] };
    const names = [term.ja, term.en, ...formerNames(term).map((f) => f.name)];
    const hit = names.some((n) => groupNameMatches(n, one, field));
    return t.negated ? !hit : hit;
  });
}

/** The book's tags' labels of each term, by key (for a term group's name). */
function termLabelCounts(books: readonly CatalogBook[]): Map<string, LabelCounts> {
  const out = new Map<string, LabelCounts>();
  for (const b of books) {
    const seen = new Set<string>();
    for (const t of bookTags(b.tags)) {
      if (!t.term || !t.lang || seen.has(`${t.term.id} ${t.lang}`)) continue;
      seen.add(`${t.term.id} ${t.lang}`);
      const key = `t:${t.term.id}`;
      const c = out.get(key) ?? { ja: 0, en: 0 };
      c[t.lang] += 1;
      out.set(key, c);
    }
  }
  return out;
}

export class OfflineCatalog {
  private reading: Promise<OfflineData> | null = null;
  private cached: OfflineData | null = null;
  /** Bumped by invalidate(): a read started before it is not kept. */
  private generation = 0;

  /**
   * `load` reads the device's data. It is read once and kept until `invalidate()` (a
   * page visit, a change to book states, positions, collections or the copies), so the
   * many requests of one page (a list, its count, the tab and chip counts) don't each
   * read every copy and record again.
   */
  constructor(private readonly load: () => Promise<OfflineData>) {}

  /** The next request reads the device's data again. */
  invalidate(): void {
    this.generation += 1;
    this.cached = null;
    this.reading = null;
  }

  /** Requests made at the same moment share one read; later ones use what it read. */
  private data(): Promise<OfflineData> {
    if (this.cached) return Promise.resolve(this.cached);
    if (!this.reading) {
      const generation = this.generation;
      const reading = this.load();
      this.reading = reading;
      reading.then(
        (data) => {
          if (this.reading === reading) this.reading = null;
          if (this.generation === generation) this.cached = data;
        },
        () => {
          if (this.reading === reading) this.reading = null;
        }
      );
    }
    return this.reading;
  }

  /** Thumbnails are already blob: URLs. */
  absolute(url: string): string {
    return url;
  }

  /** Series figures of the stored books (series-figures.ts), kept until they or the day change. */
  private figureCache: { data: OfflineData; key: string; figures: OfflineFigures } | null = null;

  private figures(data: OfflineData): OfflineFigures {
    const now = Date.now();
    const rules = keptRulesNow();
    const key = `${JSON.stringify(rules)}|${Math.floor(now / 86400000)}`;
    const hit = this.figureCache;
    if (hit && hit.data === data && hit.key === key) return hit.figures;
    const figures = offlineFigures(data.books, rules, now);
    this.figureCache = { data, key, figures };
    return figures;
  }

  /**
   * `seriesTab`: rating:/ratings:/readers: read the series' figures (the Series tab, as the
   * server's figureTerms); kept: always reads the book's series.
   */
  private context(
    data: OfflineData,
    tab: { seriesTab?: boolean; library?: string } = {}
  ): MatchContext {
    const ids = new Set(data.books.map((b) => b.id));
    const audio = data.audioOnDevice ?? new Set<string>();
    let next: Set<string> | undefined;
    return {
      states: data.states,
      onDevice: (id) => ids.has(id),
      audioOnDevice: (id) => ids.has(id) && audio.has(id),
      isNext: (id) => {
        next ??= new Set(offlineNext(data).map((e) => e.bookId));
        return next.has(id);
      },
      bookmeterLists: (id) => data.bookmeterLists?.get(id) ?? NO_LISTS,
      hardcoverLists: (id) => data.hardcoverLists?.get(id) ?? NO_LISTS,
      seriesTab: tab.seriesTab ?? false,
      unitOf: offlineUnitOf(data),
      figure: (book, key) => {
        const figures = this.figures(data);
        const f = tab.seriesTab
          ? groupFigureOf(figures, book.series?.name ?? null, tab.library)
          : bookSeriesFigure(figures, book);
        return figureTermValue(f, key);
      }
    };
  }

  private visible(
    data: OfflineData,
    opts: { library?: string; includeMissing?: boolean } = {}
  ): CatalogBookDetail[] {
    return data.books.filter(
      (b) => (!opts.library || b.libraryId === opts.library) && (opts.includeMissing || !b.missing)
    );
  }

  /** The books of a list, unsorted (books() and count()). */
  private listed(data: OfflineData, query: BookListQuery): CatalogBookDetail[] {
    const parsed = parseOrThrow(query.q);
    const scoped = query.scope ? parseOrThrow(query.scope) : null;
    const ctx = this.context(data);
    const members = query.collection
      ? new Set((data.items.get(query.collection) ?? []).map((i) => i.bookId))
      : null;
    const g = query.group;
    return this.visible(data, { library: query.library }).filter(
      (b) =>
        (!g ||
          (g.by === 'series'
            ? (b.series?.name ?? null) === g.name
            : g.by === 'tag'
              ? g.name !== null && groupKeys(b, 'tag').includes(tagKeyOfGroup(g.name, g.plain))
              : g.name !== null && fieldNames(b, FIELD[g.by]).includes(g.name))) &&
        (!members || members.has(b.id)) &&
        (!scoped || matchesQuery(b, scoped, ctx)) &&
        matchesQuery(b, parsed, ctx)
    );
  }

  async libraries(options?: RequestOptions): Promise<{
    indexer: { enabled: boolean; error: string | null };
    libraries: CatalogLibrary[];
  }> {
    const data = await this.data();
    checkAborted(options);
    return { indexer: { enabled: true, error: null }, libraries: data.libraries };
  }

  async books(
    query: BookListQuery & { cursor?: string; limit?: number; sort?: ServerSort<string> },
    options?: RequestOptions
  ): Promise<CatalogPage> {
    const data = await this.data();
    const list = this.listed(data, query);
    checkAborted(options);
    const bySeriesIndex = !query.sort && query.group?.by === 'series' && query.group.name !== null;
    const sort =
      query.sort && BOOK_SORTS.includes(query.sort.key as BookSortKey)
        ? (query.sort as ServerSort<BookSortKey>)
        : DEFAULT_SORT;
    list.sort(bySeriesIndex ? seriesOrder : bookComparator(sort, dayOfSort(data, sort.key)));
    const { items, nextCursor } = page(list, query.cursor, query.limit);
    return { books: items.map(summaryOf), nextCursor };
  }

  /** Every book id of a list (select mode's Select All), from this device's books. */
  async bookIds(query: BookListQuery, options?: RequestOptions): Promise<string[]> {
    const data = await this.data();
    const ids = this.listed(data, query).map((b) => b.id);
    checkAborted(options);
    return ids;
  }

  async count(query: BookListQuery, options?: RequestOptions): Promise<number> {
    const data = await this.data();
    const n = this.listed(data, query).length;
    checkAborted(options);
    return n;
  }

  /** The Filters panel's numbers (the server's catalog/facets.ts), from this device's books. */
  async facets(
    query: BookListQuery,
    tab: GroupBy | null,
    options?: RequestOptions
  ): Promise<FacetAnswer> {
    const data = await this.data();
    const parsed = parseOrThrow(query.q);
    const picks = panelPicks(parsed);
    const rest = withoutPanel(parsed, picks);
    const books = this.visible(data, {});
    const by = tab === 'tag' ? null : tab;
    const index = new FacetIndex(books.length);
    const labels: LabelCounts = { ja: 0, en: 0 };
    books.forEach((b, i) => {
      for (const t of bookTags(b.tags)) {
        const label = panelLabel(t.tag);
        if (t.term) index.addTerm(i, TAG_TERMS.indexOf(t.term));
        else if (label) index.addLabel(i, TAG_TERMS.indexOf(label.term), label.lang);
        if (t.lang && (!query.library || b.libraryId === query.library)) labels[t.lang] += 1;
      }
    });
    // Copies kept before the audiences were worked out have none: no Audience rows then.
    const answers = books.map((b, i): [number, number] => [i, b.audience ?? 0]);
    index.setAudience(answers.some(([, v]) => v) ? answers : null);
    // The list without the panel's tags; a grouped tab reads the typed search its own way.
    const inList = new Set(this.listed(data, { ...query, q: undefined }).map((b) => b.id));
    const ctx = this.context(data, {
      seriesTab: by === 'series',
      library: by ? query.library : undefined
    });
    const found = newBits(books.length);
    const pairs: [number, number][] = [];
    const groupAt = new Map<string | null, number>();
    books.forEach((b, i) => {
      if (!inList.has(b.id) || !matchesQuery(b, rest, ctx)) return;
      setBit(found, i);
      if (!by) return;
      for (const key of groupKeys(b, by)) {
        if (by === 'author' && (key === null || !groupNameMatches(key, rest, 'author'))) continue;
        if (!groupAt.has(key)) groupAt.set(key, groupAt.size);
        pairs.push([i, groupAt.get(key) as number]);
      }
    });
    const scope = query.scope ? parseOrThrow(query.scope) : { terms: [] };
    const lang =
      queryLabelLang({ terms: [...rest.terms, ...scope.terms] }) ??
      (labels.en > labels.ja ? 'en' : 'ja');
    checkAborted(options);
    return {
      lang,
      ...facetCounts(
        index,
        found,
        picks,
        lang,
        by ? facetGroups(books.length, pairs, groupAt.size) : null
      ),
      totals: facetTotals(index)
    };
  }

  /** Next in your series: the books' ids in the row's order (this device's books only). */
  async nextInSeries(options?: RequestOptions): Promise<string[]> {
    const data = await this.data();
    checkAborted(options);
    return offlineNext(data).map((e) => e.bookId);
  }

  async lookup(
    ids: readonly string[],
    q?: string,
    options?: RequestOptions
  ): Promise<{ books: CatalogBook[] }> {
    return this.lookupWith(ids, { q, includeMissing: false }, options);
  }

  async lookupIncludingMissing(
    ids: readonly string[],
    options?: RequestOptions
  ): Promise<{ books: CatalogBook[] }> {
    return this.lookupWith(ids, { includeMissing: true }, options);
  }

  private async lookupWith(
    ids: readonly string[],
    opts: { q?: string; includeMissing: boolean },
    options?: RequestOptions
  ): Promise<{ books: CatalogBook[] }> {
    const data = await this.data();
    const parsed = parseOrThrow(opts.q);
    const ctx = this.context(data);
    const byId = new Map(
      this.visible(data, { includeMissing: opts.includeMissing }).map((b) => [b.id, b])
    );
    const books = [...new Set(ids)]
      .slice(0, MAX_LOOKUP_IDS)
      .map((id) => byId.get(id))
      .filter((b): b is CatalogBookDetail => !!b && matchesQuery(b, parsed, ctx))
      .map(summaryOf);
    checkAborted(options);
    return { books };
  }

  async book(id: string, options?: RequestOptions): Promise<CatalogBookDetail> {
    const data = await this.data();
    checkAborted(options);
    const book = data.books.find((b) => b.id === id);
    if (!book) {
      throw new LibraryApiError('server', 'This book is not on this device.', 404, 'not_found');
    }
    return book;
  }

  /** Search suggestions (search palette step 1): the same as the server's GET /names. */
  async names(query: NameListQuery): Promise<NameCount[]> {
    const data = await this.data();
    const visible = this.visible(data, { library: query.library });
    if (query.field === 'tag') {
      // One tag across languages (the server's names.ts): a term once, by the label most of its
      // books carry here, the other label as its detail.
      const counts = new Map<string, number>();
      for (const b of visible) {
        for (const key of groupKeys(b, 'tag')) counts.set(key!, (counts.get(key!) ?? 0) + 1);
      }
      const labels = termLabelCounts(visible);
      const all = [...counts].map(([key, count]) => {
        const term = key.startsWith('t:') ? termById(key.slice(2)) : undefined;
        if (!term) return { name: key.slice(2), count };
        const c = labels.get(key) ?? { ja: 0, en: 0 };
        const en = c.en > c.ja;
        return { name: en ? term.en : term.ja, count, detail: en ? term.ja : term.en };
      });
      return rankNames(all, query.text, [], query.limit ?? MAX_SUGGESTIONS);
    }
    const counts = new Map<string, number>();
    for (const b of visible) {
      for (const name of fieldNames(b, query.field)) counts.set(name, (counts.get(name) ?? 0) + 1);
    }
    const all = [...counts].map(([name, count]) => ({ name, count }));
    return rankNames(all, query.text, [], query.limit ?? MAX_SUGGESTIONS);
  }

  async groups(query: GroupListQuery, options?: RequestOptions): Promise<CatalogGroupPage> {
    const data = await this.data();
    const parsed = parseOrThrow(query.q);
    const ctx = this.context(data);
    // The typed search on the Series tab tests the series' figures (series-figures.ts).
    const tabCtx = this.context(data, {
      seriesTab: query.by === 'series',
      library: query.library
    });
    const field = FIELD[query.by];
    // A collection's books only (2026-11-24): every number counts only those books.
    const scoped = query.scope ? parseOrThrow(query.scope) : null;
    const inCollection = query.collection
      ? new Set((data.items.get(query.collection) ?? []).map((i) => i.bookId))
      : null;
    const visible = this.visible(data, { library: query.library }).filter(
      (b) => (!inCollection || inCollection.has(b.id)) && (!scoped || matchesQuery(b, scoped, ctx))
    );

    const members = new Map<string | null, CatalogBookDetail[]>();
    for (const b of visible) {
      for (const key of groupKeys(b, query.by)) {
        const list = members.get(key) ?? [];
        list.push(b);
        members.set(key, list);
      }
    }
    const filtered = parsed.terms.length > 0;
    const hits = new Set<string | null>();
    if (filtered) {
      for (const b of visible) {
        if (!matchesQuery(b, parsed, tabCtx)) continue;
        for (const key of groupKeys(b, query.by)) {
          if (key === null || tagKeyMatches(key, parsed, field)) hits.add(key);
        }
      }
    }
    // Recently viewed part 2: only the groups asked for by exact name.
    const named = query.names
      ? new Set(query.by === 'tag' ? query.names.map((n) => tagKeyOfGroup(n, false)) : query.names)
      : null;
    // Tags: a term group's name in this view (tag-terms.ts termGroupName).
    const labelCounts = query.by === 'tag' ? termLabelCounts(visible) : null;
    const view = labelCounts
      ? labelView(
          [...labelCounts.values()].reduce((sum, c) => ({ ja: sum.ja + c.ja, en: sum.en + c.en }), {
            ja: 0,
            en: 0
          }),
          tagLabelsMixed$.getValue(),
          queryLabelLang(parsed)
        )
      : null;
    const shownName = (key: string | null): string | null => {
      if (key === null || query.by !== 'tag') return key;
      const id = key.slice(2);
      const term = key.startsWith('t:') ? termById(id) : undefined;
      if (term && view) return termGroupName(term, labelCounts?.get(key) ?? { ja: 0, en: 0 }, view);
      return id;
    };
    const rows = [...members.entries()]
      .filter(
        ([key]) =>
          (query.by === 'series' || key !== null) &&
          (!filtered || hits.has(key)) &&
          (!named || (key !== null && named.has(key)))
      )
      .map(([key, books]) => ({
        key,
        name: shownName(key),
        plain: query.by === 'tag' && key !== null && key.startsWith('p:'),
        books,
        bookCount: books.length,
        newestAddedAt: books.reduce((n, b) => Math.max(n, b.addedAt), 0)
      }));
    const sort =
      query.sort && GROUP_SORTS.includes(query.sort.key as GroupSortKey)
        ? (query.sort as ServerSort<GroupSortKey>)
        : undefined;
    // The figures (series-figures.ts): a series' own, an author's over their works here.
    let authorFigures: Map<string, SeriesFigure> | null = null;
    const figureOf = (name: string | null): SeriesFigure | null => {
      if (name === null || query.by === 'tag') return null;
      const figures = this.figures(data);
      if (query.by === 'series') return groupFigureOf(figures, name, query.library);
      authorFigures ??= authorFiguresOf(visible, figures, scoreParamsNow(), (b) =>
        groupKeys(b, 'author').filter((k): k is string => k !== null)
      );
      return authorFigures.get(name) ?? null;
    };
    const values = new Map<string | null, number | null>();
    if (sort && FIGURE_SORTS.includes(sort.key)) {
      for (const r of rows) {
        values.set(r.name, figureSortValue(figureOf(r.name), sort.key as 'rating'));
      }
    }
    rows.sort(groupComparator(sort, (r) => values.get(r.name) ?? null));
    const { items, nextCursor } = page(rows, query.cursor, query.limit);
    const spread = tileSpreader();
    const unitOf = offlineUnitOf(data);
    const groups: CatalogGroup[] = items.map((r) => {
      const card: CatalogGroup = {
        by: query.by,
        name: r.name,
        bookCount: r.bookCount,
        newestAddedAt: r.newestAddedAt,
        ...groupLengths(r.books, unitOf)
      };
      if (r.plain) card.plain = true;
      if (query.by === 'series' && r.name !== null) {
        const ordered = [...r.books].sort(seriesOrder);
        card.bookIds = ordered.map((b) => b.id);
        card.cover = ordered.length ? tileOf(ordered[0]) : null;
      } else {
        const byId = new Map(r.books.map((b) => [b.id, b]));
        card.tiles = spread(
          collage(r.books, [], TILE_POOL).map((id) => byId.get(id) as CatalogBook)
        ).map(tileOf);
      }
      // Under a figure sort only, as the server (the only time the cards show them).
      const f = values.size ? figureOf(r.name) : null;
      if (f && (f.rating || f.readers !== null || f.kept !== null)) card.figures = f;
      return card;
    });
    checkAborted(options);
    return { groups, nextCursor, total: rows.length };
  }

  /** The Collections page's cards (cards.ts): built-ins, then collections by id. */
  async collectionCards(options?: RequestOptions): Promise<{ cards: CollectionCardData[] }> {
    const data = await this.data();
    const ctx = this.context(data);
    const visible = this.visible(data).sort(newestFirst);
    const byId = new Map(visible.map((b) => [b.id, b]));
    const opened = openedOrder(data.positions);
    const cards: CollectionCardData[] = [];
    const add = (card: CollectionCardData, members: () => CatalogBook[]) => {
      try {
        const list = members();
        cards.push({
          ...card,
          bookCount: list.length,
          tiles: collage(list, opened).map((id) => tileOf(byId.get(id) as CatalogBook))
        });
      } catch (error) {
        const code = error instanceof LibraryApiError && error.code ? error.code : 'failed';
        cards.push({ ...card, error: { code, message: (error as Error).message } });
      }
    };
    const search = (query: string) => () => {
      const parsed = parseOrThrow(query);
      return visible.filter((b) => matchesQuery(b, parsed, ctx));
    };
    for (const b of BUILTIN_COLLECTIONS) {
      add({ id: b.id, builtin: true, query: b.query, bookCount: 0, tiles: [] }, search(b.query));
    }
    const sorted = [...data.collections].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    for (const c of sorted) {
      if (c.type === 'smart') {
        const query = c.query ?? '';
        add({ id: c.id, builtin: false, query, bookCount: 0, tiles: [] }, search(query));
      } else {
        add({ id: c.id, builtin: false, bookCount: 0, tiles: [] }, () => {
          const ids = new Set((data.items.get(c.id) ?? []).map((i) => i.bookId));
          return visible.filter((b) => ids.has(b.id));
        });
      }
    }
    checkAborted(options);
    return { cards };
  }
}
