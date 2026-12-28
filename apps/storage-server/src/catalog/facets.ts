/**
 * The numbers in the Library's Filters panel (2026-12-27, GET /facets): how many books, or series
 * or authors on those tabs, the list would have with each stage-5 tag. The counting is the web
 * app's (apps/web/src/lib/library/facets.ts, from the query bundle).
 *
 * Everything runs in the search worker: which books each tag finds is read once per version of the
 * catalog, and the books the rest of the search finds are kept for the last few searches, so
 * ticking tags one after another only counts bits.
 */
import type Database from 'better-sqlite3';
import { audienceKnown } from '../audience/store';
import { bookListVersion, catalogVersion } from './catalog-version';
import {
  collectionMemberSql,
  groupMemberSql,
  SQL_BOOK_FROM,
  visibilitySql,
  type CatalogUser,
  type GroupBy,
  type ListFilter,
} from './queries';
import { parseOrThrow, QUERY_BUNDLE, usesRegex, type ParsedQuery } from './query-parser';
import { groupNameSql, querySql, type SqlCondition } from './search-sql';
import { figureTerms } from './series-figures';
import { labelTags, termOfGid, walkTagLinks } from './tag-groups';
import { queryLabelLang, TERM_INDEX, type TagTerm, type TermLang } from './tag-terms';

type Bits = Uint32Array;
interface FacetIndex {
  addTerm(book: number, term: number): void;
  addLabel(book: number, term: number, lang: TermLang): void;
  setAudience(answers: Iterable<readonly [number, number]> | null): void;
}
interface FacetGroups {
  starts: Int32Array;
  ids: Int32Array;
  count: number;
}
type PanelPicks = ReadonlyMap<string, unknown>;

export interface FacetAnswer {
  lang: TermLang;
  counts: Record<string, number>;
  total: number;
  totals: Record<string, number>;
}

interface FacetsBundle {
  FacetIndex: new (size: number) => FacetIndex;
  newBits(size: number): Bits;
  setBit(bits: Bits, i: number): void;
  facetGroups(size: number, pairs: (readonly [number, number])[], count: number): FacetGroups;
  facetCounts(
    index: FacetIndex,
    rest: Bits,
    picks: PanelPicks,
    lang: TermLang,
    groups: FacetGroups | null,
  ): { total: number; counts: Record<string, number> };
  facetTotals(index: FacetIndex): Record<string, number>;
  panelPicks(query: ParsedQuery): PanelPicks;
  withoutPanel(query: ParsedQuery, picks?: PanelPicks): ParsedQuery;
  panelLabel(name: string): { term: TagTerm; lang: TermLang } | undefined;
}

// eslint-disable-next-line @typescript-eslint/no-require-imports
const bundle = require(QUERY_BUNDLE) as FacetsBundle;

export interface FacetJob {
  /** The book list's version (ratings and counts don't move it): which books each tag finds is kept for it. */
  catalog: string;
  /** Every write that sorts and filters read (ratings, audiences). */
  figures: string;
  /** The user's newest record too: the books the search finds are kept for it. */
  version: string;
  /** The books of the search without the panel's own tags: (id, group id). */
  sql: string;
  params: unknown[];
  grouped: boolean;
  /** The typed search; its panel tags are read from it. */
  query: string;
  libraryId: string | null;
  lang: TermLang | null;
}

export interface PlannedFacets {
  job: FacetJob;
  /** A pattern in the search: the job gets the search's own time limit. */
  regex: boolean;
}

/** The job for a list's filters (the same conditions as the list; `tab`: a grouped tab). */
export function planFacets(
  db: Database.Database,
  user: CatalogUser,
  filter: ListFilter,
  tab: GroupBy | null,
  userRevision: number,
): PlannedFacets {
  const parsed = parseOrThrow(filter.query);
  const scope = filter.scope ? parseOrThrow(filter.scope) : null;
  const rest = bundle.withoutPanel(parsed);
  const device = user.deviceId ?? null;
  // Tags are the panel's own subject: on the Tags tab it counts books.
  const by = tab === 'tag' ? null : tab;
  const conds: SqlCondition[] = [...visibilitySql(filter)];
  if (filter.group) conds.push(groupMemberSql(filter.group, db));
  if (filter.collection) conds.push(collectionMemberSql(user.id, filter.collection));
  if (scope) {
    const figures = figureTerms(db, user.id, { seriesTab: false });
    conds.push(...querySql(scope, user.id, db, device, figures));
  }
  const figures = figureTerms(db, user.id, {
    seriesTab: by === 'series',
    libraryId: by ? filter.libraryId : undefined,
  });
  conds.push(...querySql(rest, user.id, db, device, figures));
  // On the Authors tab author: also picks the authors by name (groups.ts).
  if (by === 'author') conds.push(...groupNameSql(rest, 'author', 'gn.name'));
  const join =
    by === 'author'
      ? 'JOIN book_authors ga ON ga.book_id = b.id JOIN authors gn ON gn.id = ga.author_id'
      : '';
  const figuresVersion = catalogVersion(db);
  const gid = by === 'author' ? 'ga.author_id' : by === 'series' ? 'b.series_id' : 'NULL';
  return {
    regex: usesRegex(parsed) || (scope !== null && usesRegex(scope)),
    job: {
      catalog: bookListVersion(db),
      figures: figuresVersion,
      version: `${figuresVersion}:${userRevision}`,
      sql: `SELECT b.id, ${gid} ${SQL_BOOK_FROM} ${join}
             ${conds.length ? `WHERE ${conds.map((c) => c.sql).join(' AND ')}` : ''}`,
      params: conds.flatMap((c) => c.params),
      grouped: by !== null,
      query: filter.query ?? '',
      libraryId: filter.libraryId ?? null,
      lang: queryLabelLang({ terms: [...rest.terms, ...(scope?.terms ?? [])] }),
    },
  };
}

interface Loaded {
  catalog: string;
  at: Map<string, number>;
  index: FacetIndex;
  totals: Record<string, number>;
  /** The `figures` version the audiences were read at. */
  audienceAt: string | null;
  /** Labels of each language per library ('' = every library). */
  labels: Map<string, Record<TermLang, number>>;
  /** The books of the last few searches. */
  rests: Map<string, { version: string; rest: Bits; groups: FacetGroups | null }>;
}

const loaded = new WeakMap<Database.Database, Loaded>();
/** Searches whose books are kept. */
const RESTS = 8;

function load(db: Database.Database, catalog: string): Loaded {
  const hit = loaded.get(db);
  if (hit && hit.catalog === catalog) return hit;
  const at = new Map<string, number>();
  const libraries: string[] = [];
  const visible = visibilitySql({});
  for (const [id, library] of db
    .prepare(
      `SELECT b.id, b.library_id ${SQL_BOOK_FROM} WHERE ${visible.map((c) => c.sql).join(' AND ')}`,
    )
    .raw()
    .iterate() as IterableIterator<[string, string]>) {
    at.set(id, libraries.length);
    libraries.push(library);
  }
  const index = new bundle.FacetIndex(at.size);
  const labels = new Map<string, Record<TermLang, number>>([['', { ja: 0, en: 0 }]]);
  // Tags that only the label itself finds: guarded labels, other spellings of a label.
  const exact = labelTags(db);
  const spelled = new Map<number, { term: number; lang: TermLang }>();
  for (const [id, name] of db.prepare('SELECT id, name FROM tags').raw().iterate() as Iterable<
    [number, string]
  >) {
    const label = exact.get(id);
    const other = label ? undefined : bundle.panelLabel(name);
    if (label) spelled.set(id, { term: label.index, lang: label.lang });
    else if (other) {
      spelled.set(id, { term: TERM_INDEX.get(other.term.id) as number, lang: other.lang });
    }
  }
  walkTagLinks(db, (gid, bookId, link) => {
    const book = at.get(bookId);
    if (book === undefined) return;
    const term = termOfGid(gid);
    if (!term) {
      const label = spelled.get(gid);
      if (label) index.addLabel(book, label.term, label.lang);
      return;
    }
    index.addTerm(book, TERM_INDEX.get(term.id) as number);
    if (!link.lang) return;
    for (const key of ['', libraries[book]]) {
      let n = labels.get(key);
      if (!n) labels.set(key, (n = { ja: 0, en: 0 }));
      n[link.lang] += 1;
    }
  });
  const next: Loaded = {
    catalog,
    at,
    index,
    totals: {},
    audienceAt: null,
    labels,
    rests: new Map(),
  };
  loaded.set(db, next);
  return next;
}

/** Whom the books are for, read again after every write that can change it (yours included). */
function loadAudience(db: Database.Database, data: Loaded, figures: string): void {
  if (data.audienceAt === figures) return;
  const rows: [number, number][] = [];
  const known = audienceKnown(db);
  if (known) {
    for (const [id, value] of db
      .prepare('SELECT book_id, value FROM book_audience WHERE value IS NOT NULL')
      .raw()
      .iterate() as IterableIterator<[string, number]>) {
      const book = data.at.get(id);
      if (book !== undefined) rows.push([book, value]);
    }
  }
  data.index.setAudience(known ? rows : null);
  data.totals = bundle.facetTotals(data.index);
  data.audienceAt = figures;
}

/** Runs a job (search-worker.ts; in tests on the given connection). */
export function computeFacets(db: Database.Database, job: FacetJob): FacetAnswer {
  const data = load(db, job.catalog);
  loadAudience(db, data, job.figures);
  const key = JSON.stringify([job.sql, job.params]);
  let hit = data.rests.get(key);
  if (!hit || hit.version !== job.version) {
    const size = data.at.size;
    const rest = bundle.newBits(size);
    const pairs: [number, number][] = [];
    const groupAt = new Map<number | null, number>();
    for (const [id, gid] of db
      .prepare(job.sql)
      .raw()
      .iterate(...job.params) as IterableIterator<[string, number | null]>) {
      const book = data.at.get(id);
      if (book === undefined) continue;
      bundle.setBit(rest, book);
      if (!job.grouped) continue;
      let group = groupAt.get(gid);
      if (group === undefined) groupAt.set(gid, (group = groupAt.size));
      pairs.push([book, group]);
    }
    const groups = job.grouped ? bundle.facetGroups(size, pairs, groupAt.size) : null;
    hit = { version: job.version, rest, groups };
  }
  data.rests.delete(key);
  data.rests.set(key, hit);
  if (data.rests.size > RESTS) data.rests.delete(data.rests.keys().next().value as string);
  const labels = data.labels.get(job.libraryId ?? '') ?? { ja: 0, en: 0 };
  const lang = job.lang ?? (labels.en > labels.ja ? 'en' : 'ja');
  const picks = bundle.panelPicks(parseOrThrow(job.query));
  return {
    lang,
    ...bundle.facetCounts(data.index, hit.rest, picks, lang, hit.groups),
    totals: data.totals,
  };
}
