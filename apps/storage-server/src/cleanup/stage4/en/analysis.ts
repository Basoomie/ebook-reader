/**
 * English books part D: stage 4 for an English library, Preview only. One pass over the
 * library's books: read (each book's lookups' inputs from stage 2's stored file evidence and the
 * reader's snapshot) → lookups (the requests through the shared fetch queue, follow-ups planned
 * from the answers, at most `en4.rounds` rounds) → decide (rules.ts on the records that are the
 * book) → done. Its results stay in its own tables (cleanup.db 67 `en4_books`, `en4_requests`):
 * nothing is proposed and nothing is written to Calibre (On is part E).
 *
 * The Japanese stage 4 (../analysis.ts) is never used here, and this pass is never built for a
 * Japanese library. Requests carry no waiter (the Japanese lookups take every ready waiter): the
 * pass reads its requests' states by id.
 *
 * A refused site (Amazon US's per-address limit, Goodreads' 202/503) keeps its requests queued
 * with production's back-off (queue.ts): the pass waits on them, paused, never failed.
 */
import type Database from 'better-sqlite3';
import { existsSync, statSync } from 'node:fs';
import type { FetchQueue, RequestSpec } from '../queue';
import type { En4Settings, FetchSite } from '../../settings';
import { getStage, updateStage } from '../../stages';
import { loadEvidence } from '../../stage2';
import { readStage2SnapshotAsync, type Stage2Book } from '../../stage2-snapshot';
import { readStage4ExtrasAsync } from '../snapshot4';
import { yoursOf } from '../../edits/yours';
import { pyQuotePlus } from '../../audio/online-requests';
import { pyQuote } from '../pick';
import {
  goodreadsIdFromUrl,
  openLibraryAuthorKeys,
  openLibraryGoodreads,
  parseAmazonDp,
  parseAmazonSearch,
  parseGooglePage,
  parseGoodreads,
  parseJnovelCatalog,
  parseJnovelVolumes,
  parseOpenLibraryAuthor,
  parseOpenLibraryIsbn,
  parseOpenLibrarySearch,
  parseRanobedbBooks,
  to13,
  type EnRecord,
} from './parse';
import {
  EN_STAGE4_RULES_VERSION,
  decideAll,
  judgeRecord,
  mainTitleKey,
  rightRecords,
  type EnBookFacts,
  type EnDecisions,
  type EnHeard,
  type EnStage4Field,
  type EnVia,
} from './rules';
import { englishInputs, JNOVEL_PUBLISHER, type EnInputs } from './inputs';
import { AMAZON_US } from '../../en/stage2-rules';
import { evaluateEn4Gate } from './gate';
import { guardAuthors, guardSeries, guardTitle, type Guard } from './change-guard';

export const EN4_STAGE = 4;

export interface En4Deps {
  db: Database.Database;
  queue: FetchQueue;
  libraryId: string;
  /** The reader's snapshot copy of the library's metadata.db. */
  snapshotFile: () => string;
  settings: () => En4Settings;
  /** The English labeled books (english/books.json), for the gate; null when none is set. */
  labelsFile: () => string | null;
  /**
   * English books part I: the books an arrivals run hasn't finished with (arrivals/held-books.ts),
   * of the snapshot's; the library-wide pass leaves them to their run. None when not given.
   */
  held?: (uuids: Iterable<string>) => Set<string>;
  log?: (msg: string) => void;
}

export type En4Phase = 'read' | 'lookups' | 'done';

export interface En4Progress {
  libraryId: string;
  phase: En4Phase;
  rulesVersion: number;
  /** The snapshot the read phase read (its mtime): a newer one reads again. */
  snapshotMtime: number | null;
  books: number;
  read: number;
  waiting: number;
  decided: number;
  errors: number;
  /** Changes per field against Calibre (automatic and review together) and the review part. */
  changes: Partial<Record<En4ChangeField, number>>;
  review: Partial<Record<En4ChangeField, number>>;
  startedAt: number;
  finishedAt: number | null;
  error: string | null;
  /**
   * English books part I: the books an arrivals run held when the pass read the snapshot. Once
   * a run lets one go, the pass decides it again from its stored answers before its proposals
   * are due (its row holds the run's decision, made before the run's own writes).
   */
  held?: string[];
}

/** One change the pass would make (Preview), against Calibre's current value. */
/** Part E adds the illustrators (proposed only where Calibre has none). */
export type En4ChangeField = EnStage4Field | 'illustrators';

export interface En4Change {
  field: En4ChangeField;
  old: string | null;
  new: string;
  from: string;
  /** Goes to review (never automatic): a different id, a publisher (paused alone, Q23)… */
  review: boolean;
  why: string | null;
}

interface StepAnswer {
  step: string;
  state: string;
  body: string | null;
  url: string;
}

/** An ISBN of the English-language groups (978-0, 978-1, 979-8). */
const ENGLISH_ISBN = /^(?:978[01]|9798)/;

/** The step names, each one request of a book. */
const STEP = {
  olIsbn: (n: string) => `ol-isbn:${n}`,
  olAuthor: (k: string) => `ol-a:${k}`,
  olSearch: 'ol-s',
  grIsbn: (n: string) => `gr-isbn:${n}`,
  grId: (id: string) => `gr-id:${id}`,
  gbIsbn: (n: string) => `gb-isbn:${n}`,
  amzDp: (a: string) => `amz-dp:${a}`,
  amzSearch: 'amz-s',
  rdb: 'rdb',
  jnCatalog: (skip: number) => `jn-cat:${skip}`,
  jnVolumes: (slug: string) => `jn-vol:${slug}`,
};

/** The request of a step. */
export function requestOf(step: string, inputs: EnInputs, priority: number): RequestSpec | null {
  const [kind, ...rest] = step.split(':');
  const arg = rest.join(':');
  const spec = (site: FetchSite, key: string, url: string): RequestSpec => ({
    site,
    key,
    url,
    priority,
  });
  switch (kind) {
    case 'ol-isbn':
      return spec('openlibrary', `isbn:${arg}`, `https://openlibrary.org/isbn/${arg}.json`);
    case 'ol-a':
      return spec('openlibrary', `author:${arg}`, `https://openlibrary.org${arg}.json`);
    case 'ol-s': {
      const q = `${inputs.title} ${inputs.author}`.trim();
      return spec(
        'openlibrary',
        `search:${q}`,
        `https://openlibrary.org/search.json?q=${pyQuotePlus(q)}&fields=*&limit=5`,
      );
    }
    case 'gr-isbn':
      return spec('goodreads', `isbn:${arg}`, `https://www.goodreads.com/book/isbn/${arg}`);
    case 'gr-id':
      return spec('goodreads', `show:${arg}`, `https://www.goodreads.com/book/show/${arg}`);
    case 'gb-isbn':
      return spec(
        'googlebooks-en',
        `isbn:${arg}`,
        `https://books.google.com/books?vid=ISBN${arg}&hl=en`,
      );
    case 'amz-dp':
      return spec('amazon-us-dp', `dp:${arg}`, `https://www.amazon.com/dp/${arg}`);
    case 'amz-s': {
      const q = `${inputs.title} ${inputs.author}`.trim();
      return spec(
        'amazon-us-search',
        `kindle:${q}`,
        `https://www.amazon.com/s?k=${pyQuotePlus(q)}&i=digital-text`,
      );
    }
    case 'rdb':
      return spec(
        'ranobedb',
        `en-search:${inputs.title}`,
        `https://ranobedb.org/api/v0/books?q=${pyQuote(inputs.title)}&limit=5`,
      );
    case 'jn-cat':
      return spec(
        'jnovel',
        `series:${arg}`,
        `https://labs.j-novel.club/app/v2/series?format=json&limit=500&skip=${arg}`,
      );
    case 'jn-vol':
      return spec(
        'jnovel',
        `volumes:${arg}`,
        `https://labs.j-novel.club/app/v2/series/${arg}/volumes?format=json`,
      );
    default:
      return null;
  }
}

/** The first round's steps of a book. */
export function firstSteps(inputs: EnInputs): string[] {
  const out: string[] = [];
  for (const n of inputs.isbns) out.push(STEP.olIsbn(n), STEP.grIsbn(n), STEP.gbIsbn(n));
  if (inputs.asin) out.push(STEP.amzDp(inputs.asin));
  if (inputs.title) out.push(STEP.amzSearch);
  if (inputs.isbns.length === 0 && inputs.title) out.push(STEP.olSearch);
  if (inputs.lightNovel && inputs.title) out.push(STEP.rdb);
  if (inputs.lightNovel && JNOVEL_PUBLISHER.test(inputs.facts.filePublishers.join(' ')))
    out.push(STEP.jnCatalog(0));
  return out;
}

/** What one answer gives: its records (each step's own), and how they were reached. */
export interface ParsedStep {
  step: string;
  via: EnVia;
  key?: string;
  records: EnRecord[];
}

/** Answers turned into records (Open Library's people named from its author records). */
export function parseSteps(answers: readonly StepAnswer[], facts: EnBookFacts): ParsedStep[] {
  const names = new Map<string, string>();
  for (const a of answers) {
    if (!a.step.startsWith('ol-a:') || a.state !== 'done' || !a.body) continue;
    const p = parseOpenLibraryAuthor(a.body);
    if (p) names.set(p.key, p.name);
  }
  const out: ParsedStep[] = [];
  for (const a of answers) {
    const [kind, ...rest] = a.step.split(':');
    const arg = rest.join(':');
    const body = a.state === 'done' ? a.body : null;
    const records = (() => {
      if (!body) return [];
      try {
        switch (kind) {
          case 'ol-isbn':
            return parseOpenLibraryIsbn(body, names);
          case 'ol-s':
            return parseOpenLibrarySearch(body);
          case 'gr-isbn':
          case 'gr-id':
            return parseGoodreads(body).map((r) => ({
              ...r,
              goodreads: r.goodreads || goodreadsIdFromUrl(a.url),
            }));
          case 'gb-isbn':
            return parseGooglePage(body);
          case 'amz-dp':
            return parseAmazonDp(body);
          case 'amz-s':
            return parseAmazonSearch(body);
          case 'rdb':
            return parseRanobedbBooks(body);
          case 'jn-vol':
            // A series' volumes: the one that is the book first (rightRecords looks at five).
            return parseJnovelVolumes(body, arg).filter((r) => judgeRecord(r, facts, 'search').ok);
          default:
            return [];
        }
      } catch {
        return [];
      }
    })();
    if (kind === 'ol-a' || kind === 'jn-cat') continue;
    const via: EnVia =
      kind === 'ol-isbn' || kind === 'gr-isbn' || kind === 'gb-isbn'
        ? 'isbn'
        : kind === 'amz-dp'
          ? 'asin'
          : kind === 'gr-id'
            ? 'id'
            : 'search';
    out.push({ step: a.step, via, key: via === 'search' ? undefined : arg, records });
  }
  return out;
}

/** The follow-up steps the answers call for (steps already asked left out). */
export function followUps(
  answers: readonly StepAnswer[],
  parsed: readonly ParsedStep[],
  facts: EnBookFacts,
  asked: ReadonlySet<string>,
): string[] {
  const out: string[] = [];
  const add = (s: string) => {
    if (!asked.has(s) && !out.includes(s)) out.push(s);
  };
  // Open Library's people come from their own records; its Goodreads ids where Goodreads by
  // ISBN found nothing.
  const grFound = parsed.some((p) => p.step.startsWith('gr-') && p.records.length > 0);
  for (const a of answers) {
    if (a.state !== 'done' || !a.body) continue;
    if (a.step.startsWith('ol-isbn:')) {
      for (const k of openLibraryAuthorKeys(a.body)) add(STEP.olAuthor(k));
      if (!grFound) for (const id of openLibraryGoodreads(a.body).slice(0, 1)) add(STEP.grId(id));
    }
    if (a.step.startsWith('jn-cat:')) {
      const cat = parseJnovelCatalog(a.body);
      const keys = new Set(facts.titles.map((t) => mainTitleKey(t)).filter((k) => k.length >= 4));
      const hit = cat.series.find((s) => {
        const k = mainTitleKey(s.title);
        return k.length >= 4 && [...keys].some((b) => b === k || b.startsWith(k));
      });
      if (hit) add(STEP.jnVolumes(hit.slug));
      else if (cat.full) add(STEP.jnCatalog(Number(a.step.split(':')[1]) + 500));
    }
  }
  // The Kindle page of the search's record that is the book; Goodreads and Google by an ISBN a
  // store's record that is the book gives (one).
  const { heard } = rightRecords(parsed, facts);
  const search = heard.find(
    (h) => h.record.source === 'amazon-search' && /^B0/.test(h.record.asin),
  );
  if (search) add(STEP.amzDp(search.record.asin.split(' ')[0]));
  const asked13 = new Set(
    [...asked, ...out].filter((s) => /^(?:gr|gb|ol)-isbn:/.test(s)).map((s) => s.split(':')[1]),
  );
  const storeIsbn = heard
    .filter((h) => h.record.source === 'amazon-dp' || h.record.source === 'goodreads')
    .flatMap((h) => h.record.isbns)
    .map((i) => to13(i))
    .find((i) => i && !asked13.has(i));
  if (storeIsbn) {
    if (!grFound) add(STEP.grIsbn(storeIsbn));
    add(STEP.gbIsbn(storeIsbn));
  }
  if (!out.some((s) => s.startsWith('gr-'))) {
    const s = olGoodreadsStep(heard, facts, new Set([...asked, ...out]));
    if (s) add(s);
  }
  return out;
}

/** Rules 4: the most Open Library ISBNs a book's Goodreads page is asked by. */
export const OL_GOODREADS_MAX = 3;

/**
 * Rules 4: no Goodreads page is the book (none answered, or only another volume's or a rewrite's):
 * Goodreads by an English ISBN of Open Library's record that is the book, one at a time, at most
 * OL_GOODREADS_MAX of them, whatever follow-up rounds are left (How to Win Friends: Goodreads by its
 * file had only the 2022 rewrite, and by Open Library's first ISBN the Spanish edition; a rules
 * change decides books again without new rounds).
 */
export function olGoodreadsStep(
  heard: readonly EnHeard[],
  facts: EnBookFacts,
  asked: ReadonlySet<string>,
): string | null {
  if (heard.some((h) => h.record.source === 'goodreads')) return null;
  const own = new Set(facts.fileIsbns.map((x) => to13(x.isbn)));
  const ol = [
    ...new Set(
      heard
        .filter(
          (h) => h.record.source === 'openlibrary' || h.record.source === 'openlibrary-search',
        )
        .flatMap((h) => h.record.isbns)
        .map((i) => to13(i))
        .filter((i) => i && ENGLISH_ISBN.test(i) && !own.has(i)),
    ),
  ];
  const isbnsAsked = (re: RegExp) =>
    new Set([...asked].filter((s) => re.test(s)).map((s) => s.split(':')[1]));
  const grAsked = isbnsAsked(/^gr-isbn:/);
  if (ol.filter((i) => grAsked.has(i)).length >= OL_GOODREADS_MAX) return null;
  const any = isbnsAsked(/^(?:gr|gb|ol)-isbn:/);
  const next = ol.find((i) => !any.has(i));
  return next ? STEP.grIsbn(next) : null;
}

/** Calibre's current values of the fields (the snapshot). */
export interface CalibreNow {
  title: string;
  authors: string[];
  series: string | null;
  seriesIndex: number | null;
  publisher: string | null;
  identifiers: Record<string, string>;
}

const num = (n: number | null) => (n === null ? '' : String(n));

/** The changes the decisions make against Calibre (a field that is yours never). */
export function changesOf(
  d: EnDecisions,
  now: CalibreNow,
  yours: ReadonlySet<string>,
  book: Pick<EnBookFacts, 'people' | 'pages'> | null = null,
): En4Change[] {
  const out: En4Change[] = [];
  const push = (c: En4Change) => {
    if (!yours.has(c.field) && !(c.field === 'series' && yours.has('series_index'))) out.push(c);
  };
  // Title, authors and series: automatic only as change-guard.ts allows (zero regressions).
  const guarded = (
    field: EnStage4Field,
    old: string | null,
    neu: string,
    from: string,
    g: Guard,
  ) => {
    if (g.kind !== 'none')
      push({ field, old, new: g.value ?? neu, from, review: g.kind === 'review', why: g.why });
  };
  if (d.title && d.title.title !== now.title)
    guarded(
      'title',
      now.title,
      d.title.title,
      d.title.from,
      guardTitle(now.title, d.title.title, book?.people ?? []),
    );
  if (d.authors) {
    const a = d.authors.authors.join(' & ');
    const b = now.authors.join(' & ');
    if (a !== b)
      guarded(
        'authors',
        b,
        a,
        d.authors.from,
        guardAuthors(
          now.authors,
          d.authors.authors,
          book ? { title: d.title?.title ?? now.title, pages: book.pages } : null,
        ),
      );
  }
  if (d.series) {
    const want = `${d.series.name} [${num(d.series.number)}]`;
    const has = now.series ? `${now.series} [${num(now.seriesIndex)}]` : null;
    if (want !== has)
      guarded(
        'series',
        has,
        want,
        d.series.from,
        guardSeries(now.series, now.series ? now.seriesIndex : null, d.series),
      );
  }
  // The publisher is decided and scored by the gate, never proposed: on the labeled books more
  // than half of the changes it would offer are wrong (the fix round, 2026-12-06), and a value
  // known to be wrong is never offered, not even for review (zero regressions; Q23 had sent
  // every publisher to review). It waits for rules of its own that reach the bar.
  const id = (field: EnStage4Field, key: string, value: string | null, from: string) => {
    if (!value) return;
    const has = now.identifiers[key] ?? null;
    if (has === value) return;
    // The same ISBN written another way (ISBN-10, hyphens) is no change.
    if (key === 'isbn' && has !== null && to13(has) !== '' && to13(has) === to13(value)) return;
    push({
      field,
      old: has,
      new: value,
      from,
      review: has !== null,
      why: has !== null ? `Calibre holds another ${key} id` : null,
    });
  };
  if (d.isbn) id('isbn', 'isbn', d.isbn.isbn, d.isbn.from);
  if (d.asin) id('asin', AMAZON_US, d.asin.asin, d.asin.from);
  if (d.goodreads) id('goodreads', 'goodreads', d.goodreads.id, 'goodreads');
  return out;
}

/** Part E: one decided book as the AI check reads it. */
export interface En4AiContext {
  calibreId: number;
  inputs: EnInputs;
  heard: EnHeard[];
  decisions: EnDecisions;
  calibre: CalibreNow & { illustrators: string[] | null };
  creators: { name: string; role: string | null }[];
  text: { chars: number | null; images: number | null } | null;
  yours: Set<string>;
}

interface BookRow {
  calibre_uuid: string;
  calibre_id: number;
  state: string;
  rounds: number;
  inputs_json: string | null;
}

const nowMs = () => Date.now();

/** Stage 4 of an English library (Preview only). */
export class EnStage4 {
  private readonly db: Database.Database;
  private books: Map<
    string,
    { book: Stage2Book; extras: { series: string | null; seriesIndex: number | null } | null }
  > | null = null;
  private booksMtime: number | null = null;

  constructor(private readonly deps: En4Deps) {
    this.db = deps.db;
  }

  get libraryId(): string {
    return this.deps.libraryId;
  }

  /**
   * English books part I: the snapshot's books an arrivals run hasn't finished with (read after
   * loadBooks/readBooks). The library-wide pass, its AI check and stage 5 leave them alone.
   */
  heldBooks(): Set<string> {
    return this.deps.held && this.books ? this.deps.held(this.books.keys()) : new Set();
  }

  /** The held books as a JSON list for `NOT IN (SELECT value FROM json_each(?))`. */
  heldJson(): string {
    return JSON.stringify([...this.heldBooks()]);
  }

  progress(): En4Progress | null {
    const p = getStage(this.db, this.deps.libraryId, EN4_STAGE).progress as Partial<En4Progress>;
    return p && p.libraryId === this.deps.libraryId && p.phase ? (p as En4Progress) : null;
  }

  private save(p: En4Progress, state?: string): void {
    updateStage(this.db, this.deps.libraryId, EN4_STAGE, {
      progress: p as unknown as Record<string, unknown>,
      ...(state ? { state } : {}),
    });
  }

  private snapshotMtime(): number | null {
    const f = this.deps.snapshotFile();
    try {
      return existsSync(f) ? statSync(f).mtimeMs : null;
    } catch {
      return null;
    }
  }

  /** Starts over from the read (stored answers are kept: nothing is asked twice). */
  restart(): void {
    const p: En4Progress = {
      libraryId: this.deps.libraryId,
      phase: 'read',
      rulesVersion: EN_STAGE4_RULES_VERSION,
      snapshotMtime: null,
      books: 0,
      read: 0,
      waiting: 0,
      decided: 0,
      errors: 0,
      changes: {},
      review: {},
      startedAt: nowMs(),
      finishedAt: null,
      error: null,
    };
    this.save(p, 'running');
  }

  /** Whether the pass has more to do now (a new snapshot or new rules start it again). */
  needsWork(): boolean {
    const p = this.progress();
    if (!p) return true;
    if (p.phase !== 'done') return true;
    if (p.rulesVersion !== EN_STAGE4_RULES_VERSION) return true;
    const m = this.snapshotMtime();
    if (m !== null && m !== p.snapshotMtime) return true;
    return this.released(p).length > 0;
  }

  /** The books the pass left to an arrivals run that the run has let go since (part I). */
  private released(p: En4Progress): string[] {
    if (!p.held?.length) return [];
    const still = this.deps.held ? this.deps.held(p.held) : new Set<string>();
    return p.held.filter((u) => !still.has(u));
  }

  private async loadBooks(): Promise<void> {
    const m = this.snapshotMtime();
    if (this.books && m === this.booksMtime) return;
    const file = this.deps.snapshotFile();
    const snap = await readStage2SnapshotAsync(file);
    const extras = await readStage4ExtrasAsync(file);
    const books = new Map<
      string,
      { book: Stage2Book; extras: { series: string | null; seriesIndex: number | null } | null }
    >();
    for (const b of snap.books.values()) {
      const e = extras.get(b.calibreId);
      books.set(b.uuid, {
        book: b,
        extras: e ? { series: e.series, seriesIndex: e.seriesIndex } : null,
      });
    }
    this.books = books;
    this.booksMtime = m;
  }

  private sourceName(uuid: string): string | null {
    const r = this.db
      .prepare(
        `SELECT rel_path FROM calibre_arrival_files INDEXED BY calibre_arrival_files_book
         WHERE calibre_uuid = ? AND outcome IN ('added', 'better') ORDER BY id DESC LIMIT 1`,
      )
      .get(uuid) as { rel_path: string } | undefined;
    if (!r) return null;
    const p = r.rel_path.replace(/\\/g, '/');
    return p.slice(p.lastIndexOf('/') + 1);
  }

  /** A book's inputs, from stage 2's stored evidence and the snapshot. */
  inputsOf(uuid: string): EnInputs | null {
    const b = this.books?.get(uuid);
    if (!b) return null;
    const ev = loadEvidence(this.db, this.deps.libraryId, uuid);
    return englishInputs({
      book: b.book,
      file: ev?.file ?? null,
      sourceName: this.sourceName(uuid),
      series: b.extras?.series ? { name: b.extras.series, index: b.extras.seriesIndex } : null,
    });
  }

  /**
   * One step of the pass: true when it is done (nothing left to read, ask or decide); false when
   * it did something or waits on the fetcher.
   */
  async step(stop: () => boolean): Promise<boolean> {
    let p = this.progress();
    if (p && p.phase === 'done' && this.onlyReleased(p)) {
      await this.readReleased(p);
      return false;
    }
    if (!p || (p.phase === 'done' && this.needsWork())) {
      this.restart();
      p = this.progress()!;
    }
    if (p.phase === 'read') return this.readStep(p, stop);
    if (p.phase === 'lookups') return this.lookupStep(p, stop);
    return true;
  }

  /** Every book of the snapshot gets its row; a new rules version decides every book again. */
  private async readStep(p: En4Progress, stop: () => boolean): Promise<boolean> {
    await this.loadBooks();
    if (stop()) return false;
    const books = this.books!;
    const lib = this.deps.libraryId;
    const held = this.heldBooks();
    const have = new Map(
      (
        this.db
          .prepare('SELECT calibre_uuid, state FROM en4_books WHERE library_id = ?')
          .all(lib) as { calibre_uuid: string; state: string }[]
      ).map((r) => [r.calibre_uuid, r.state]),
    );
    const insert = this.db.prepare(
      `INSERT INTO en4_books (library_id, calibre_uuid, calibre_id, state, updated_at)
       VALUES (?, ?, ?, 'read', ?)`,
    );
    const gone = this.db.prepare('DELETE FROM en4_books WHERE library_id = ? AND calibre_uuid = ?');
    const goneReq = this.db.prepare(
      'DELETE FROM en4_requests WHERE library_id = ? AND calibre_uuid = ?',
    );
    const t = nowMs();
    this.db.transaction(() => {
      for (const [uuid, b] of books)
        if (!have.has(uuid) && !held.has(uuid)) insert.run(lib, uuid, b.book.calibreId, t);
      for (const uuid of have.keys())
        if (!books.has(uuid)) {
          gone.run(lib, uuid);
          goneReq.run(lib, uuid);
        }
      // Decided books are decided again from their stored answers (new rules, a new snapshot:
      // Calibre's values, the file's evidence); nothing is asked again.
      // A book an arrivals run hasn't finished with is its run's (part I).
      this.db
        .prepare(
          `UPDATE en4_books SET state = 'waiting', updated_at = ? WHERE library_id = ? AND state IN ('decided', 'error')
             AND calibre_uuid NOT IN (SELECT value FROM json_each(?))`,
        )
        .run(t, lib, JSON.stringify([...held]));
    })();
    p.phase = 'lookups';
    p.rulesVersion = EN_STAGE4_RULES_VERSION;
    p.snapshotMtime = this.booksMtime;
    p.books = books.size - [...held].filter((u) => books.has(u)).length;
    p.held = [...held];
    this.counts(p);
    this.save(p, 'running');
    return false;
  }

  /** Whether the only work is books an arrivals run let go (same snapshot, same rules). */
  private onlyReleased(p: En4Progress): boolean {
    if (p.rulesVersion !== EN_STAGE4_RULES_VERSION) return false;
    const m = this.snapshotMtime();
    if (m !== null && m !== p.snapshotMtime) return false;
    return this.released(p).length > 0;
  }

  /**
   * The books a run let go are decided again from their stored answers against the current
   * snapshot (as the read phase does for every decided book): nothing is asked again.
   */
  private async readReleased(p: En4Progress): Promise<void> {
    await this.loadBooks();
    const books = this.books!;
    const released = this.released(p);
    const held = this.heldBooks();
    const t = nowMs();
    this.db
      .prepare(
        `UPDATE en4_books SET state = 'waiting', updated_at = ? WHERE library_id = ? AND state IN ('decided', 'error')
           AND calibre_uuid IN (SELECT value FROM json_each(?))`,
      )
      .run(t, this.deps.libraryId, JSON.stringify(released));
    const ins = this.db.prepare(
      `INSERT OR IGNORE INTO en4_books (library_id, calibre_uuid, calibre_id, state, updated_at)
       VALUES (?, ?, ?, 'read', ?)`,
    );
    for (const u of released) {
      const b = books.get(u);
      if (b) ins.run(this.deps.libraryId, u, b.book.calibreId, t);
    }
    p.phase = 'lookups';
    p.finishedAt = null;
    p.held = [...held];
    p.books = books.size - [...held].filter((u) => books.has(u)).length;
    this.counts(p);
    this.save(p, 'running');
  }

  private counts(p: En4Progress): void {
    const rows = this.db
      .prepare(
        `SELECT state, COUNT(*) AS n FROM en4_books WHERE library_id = ?
           AND calibre_uuid NOT IN (SELECT value FROM json_each(?)) GROUP BY state`,
      )
      .all(this.deps.libraryId, this.heldJson()) as { state: string; n: number }[];
    const n = (s: string) => rows.find((r) => r.state === s)?.n ?? 0;
    p.read = n('waiting') + n('decided') + n('error');
    p.waiting = n('waiting') + n('read');
    p.decided = n('decided');
    p.errors = n('error');
  }

  private enqueueSteps(uuid: string, steps: readonly string[], inputs: EnInputs): void {
    const prio = this.deps.settings().priority;
    const ins = this.db.prepare(
      `INSERT OR IGNORE INTO en4_requests (library_id, calibre_uuid, step, request_id) VALUES (?, ?, ?, ?)`,
    );
    for (const s of steps) {
      const spec = requestOf(s, inputs, prio);
      if (!spec) continue;
      const r = this.deps.queue.enqueue(spec, null);
      ins.run(this.deps.libraryId, uuid, s, r.id);
    }
  }

  /** The book's steps and their requests' states. */
  private stepsOf(uuid: string): { step: string; id: number; state: string | null; url: string }[] {
    return this.db
      .prepare(
        `SELECT r.step, r.request_id AS id, f.state, f.url FROM en4_requests r
         LEFT JOIN fetch_requests f ON f.id = r.request_id
         WHERE r.library_id = ? AND r.calibre_uuid = ?`,
      )
      .all(this.deps.libraryId, uuid) as {
      step: string;
      id: number;
      state: string | null;
      url: string;
    }[];
  }

  /**
   * New books get their first requests; books whose requests are all answered get their
   * follow-ups or their decisions. A slice of books per step.
   */
  private async lookupStep(p: En4Progress, stop: () => boolean): Promise<boolean> {
    await this.loadBooks();
    if (!(await this.lookupSlice({ notIn: this.heldJson() }, stop))) return false;
    this.counts(p);
    if (p.waiting === 0) {
      p.phase = 'done';
      p.finishedAt = nowMs();
      this.tally(p);
      this.save(p, 'done');
      // The gate on the labeled books: its verdicts pause the fields below their bars.
      const gate = evaluateEn4Gate(this.db, this.deps.libraryId, this.deps.labelsFile());
      updateStage(this.db, this.deps.libraryId, EN4_STAGE, {
        precision: { gate } as unknown as Record<string, unknown>,
      });
      return true;
    }
    this.save(p, 'running');
    // Nothing moved: the rest wait on the fetcher.
    return false;
  }

  /**
   * One slice of lookups: books read get their first requests, books whose requests are all
   * answered get their follow-ups or their decisions. `scope` limits the books: `notIn` the
   * library-wide pass (the held books left out), `in` an arrivals run's own books (part I).
   * False when stopped.
   */
  private async lookupSlice(
    scope: { notIn: string } | { in: string },
    stop: () => boolean,
  ): Promise<boolean> {
    const s = this.deps.settings();
    const lib = this.deps.libraryId;
    const only =
      'in' in scope
        ? 'AND calibre_uuid IN (SELECT value FROM json_each(?))'
        : 'AND calibre_uuid NOT IN (SELECT value FROM json_each(?))';
    const list = 'in' in scope ? scope.in : scope.notIn;
    const fresh = this.db
      .prepare(
        `SELECT calibre_uuid, calibre_id, state, rounds, inputs_json FROM en4_books
         WHERE library_id = ? AND state = 'read' ${only} LIMIT ?`,
      )
      .all(lib, list, s.sliceBooks) as BookRow[];
    for (const b of fresh) {
      if (stop()) return false;
      const inputs = this.inputsOf(b.calibre_uuid);
      if (!inputs) {
        this.setError(b.calibre_uuid, 'not in the snapshot');
        continue;
      }
      this.db.transaction(() => {
        this.enqueueSteps(b.calibre_uuid, firstSteps(inputs), inputs);
        this.db
          .prepare(
            `UPDATE en4_books SET state = 'waiting', rounds = 0, inputs_json = ?, updated_at = ?
             WHERE library_id = ? AND calibre_uuid = ?`,
          )
          .run(JSON.stringify(inputs), nowMs(), lib, b.calibre_uuid);
      })();
    }
    // Books every request of which has its answer (or none: a book with nothing to ask).
    const ready = this.db
      .prepare(
        `SELECT b.calibre_uuid, b.calibre_id, b.state, b.rounds, b.inputs_json FROM en4_books b
         WHERE b.library_id = ? AND b.state = 'waiting' ${only.replace('calibre_uuid', 'b.calibre_uuid')}
           AND NOT EXISTS (
             SELECT 1 FROM en4_requests r JOIN fetch_requests f ON f.id = r.request_id
             WHERE r.library_id = b.library_id AND r.calibre_uuid = b.calibre_uuid
               AND f.state IN ('queued', 'leased'))
         LIMIT ?`,
      )
      .all(lib, list, s.sliceBooks) as BookRow[];
    for (const b of ready) {
      if (stop()) return false;
      try {
        await this.settle(b, s.rounds);
      } catch (err) {
        this.setError(b.calibre_uuid, err instanceof Error ? err.message : String(err));
      }
      await new Promise<void>((res) => setImmediate(res));
    }
    return true;
  }

  /** Whether the pass did nothing in its last step because its books wait on the fetcher. */
  waitingOnFetcher(): boolean {
    const r = this.db
      .prepare(
        `SELECT 1 FROM en4_requests r JOIN fetch_requests f ON f.id = r.request_id
         WHERE r.library_id = ? AND f.state IN ('queued', 'leased')
           AND r.calibre_uuid NOT IN (SELECT value FROM json_each(?)) LIMIT 1`,
      )
      .get(this.deps.libraryId, this.heldJson());
    return !!r;
  }

  /** Whether the library-wide pass is done with the current snapshot and rules. */
  settled(): boolean {
    return this.progress()?.phase === 'done' && !this.needsWork();
  }

  /**
   * English books part I: an arrivals run's books read again (after its stage-2 write is in the
   * reader's snapshot): each one's row back to the read state, its stored answers kept (nothing
   * is asked twice). A book not in the snapshot is an error. Returns the books read.
   */
  async arrivalRead(uuids: readonly string[]): Promise<number> {
    await this.loadBooks();
    const lib = this.deps.libraryId;
    const books = this.books!;
    const t = nowMs();
    const up = this.db.prepare(
      `INSERT INTO en4_books (library_id, calibre_uuid, calibre_id, state, updated_at)
       VALUES (?, ?, ?, 'read', ?)
       ON CONFLICT(library_id, calibre_uuid) DO UPDATE SET calibre_id = excluded.calibre_id,
         state = 'read', rounds = 0, error = NULL, updated_at = excluded.updated_at`,
    );
    let n = 0;
    this.db.transaction(() => {
      for (const u of uuids) {
        const b = books.get(u);
        if (!b) continue;
        up.run(lib, u, b.book.calibreId, t);
        n++;
      }
    })();
    return n;
  }

  /**
   * English books part I: one step of an arrivals run's lookups over its own books (the same
   * requests, follow-ups and decisions as the library-wide pass). Returns their states; done
   * when none is still read or waiting.
   */
  async arrivalStep(
    uuids: readonly string[],
    stop: () => boolean,
  ): Promise<{ done: boolean; decided: number; errors: number; waiting: number; fetch: boolean }> {
    await this.loadBooks();
    const list = JSON.stringify(uuids);
    await this.lookupSlice({ in: list }, stop);
    const rows = this.db
      .prepare(
        `SELECT state, COUNT(*) AS n FROM en4_books WHERE library_id = ?
           AND calibre_uuid IN (SELECT value FROM json_each(?)) GROUP BY state`,
      )
      .all(this.deps.libraryId, list) as { state: string; n: number }[];
    const n = (st: string) => rows.find((r) => r.state === st)?.n ?? 0;
    const known = rows.reduce((a, r) => a + r.n, 0);
    // A run book without a row (gone from the snapshot since the read): counted as an error.
    const errors = n('error') + Math.max(0, uuids.length - known);
    const waiting = n('read') + n('waiting');
    const fetch =
      waiting > 0 &&
      !!this.db
        .prepare(
          `SELECT 1 FROM en4_requests r JOIN fetch_requests f ON f.id = r.request_id
           WHERE r.library_id = ? AND r.calibre_uuid IN (SELECT value FROM json_each(?))
             AND f.state IN ('queued', 'leased') LIMIT 1`,
        )
        .get(this.deps.libraryId, list);
    return { done: waiting === 0, decided: n('decided'), errors, waiting, fetch };
  }

  private setError(uuid: string, error: string): void {
    this.db
      .prepare(
        `UPDATE en4_books SET state = 'error', error = ?, updated_at = ? WHERE library_id = ? AND calibre_uuid = ?`,
      )
      .run(error, nowMs(), this.deps.libraryId, uuid);
  }

  /** A book whose requests are answered: its follow-ups (while rounds are left), else its decisions. */
  private async settle(b: BookRow, rounds: number): Promise<void> {
    const inputs: EnInputs | null = b.inputs_json
      ? (JSON.parse(b.inputs_json) as EnInputs)
      : this.inputsOf(b.calibre_uuid);
    if (!inputs) {
      this.setError(b.calibre_uuid, 'not in the snapshot');
      return;
    }
    // The inputs again from the current evidence (a new snapshot: Calibre's values may differ).
    const current = this.inputsOf(b.calibre_uuid) ?? inputs;
    const steps = this.stepsOf(b.calibre_uuid);
    const answers: StepAnswer[] = [];
    for (const st of steps) {
      const body =
        st.state === 'done'
          ? ((await this.deps.queue.readAnswerAsync(st.id))?.toString('utf8') ?? null)
          : null;
      answers.push({ step: st.step, state: st.state ?? 'failed', body, url: st.url ?? '' });
    }
    const parsed = parseSteps(answers, current.facts);
    const asked = new Set(steps.map((x) => x.step));
    let more = b.rounds < rounds ? followUps(answers, parsed, current.facts, asked) : [];
    if (more.length === 0) {
      // Rules 4: Goodreads by Open Library's ISBNs has its own limit, not the rounds'.
      const s = olGoodreadsStep(rightRecords(parsed, current.facts).heard, current.facts, asked);
      if (s) more = [s];
    }
    if (more.length > 0) {
      this.db.transaction(() => {
        this.enqueueSteps(b.calibre_uuid, more, current);
        this.db
          .prepare(
            `UPDATE en4_books SET rounds = rounds + 1, updated_at = ? WHERE library_id = ? AND calibre_uuid = ?`,
          )
          .run(nowMs(), this.deps.libraryId, b.calibre_uuid);
      })();
      return;
    }
    const { heard, refuted } = rightRecords(parsed, current.facts);
    const decisions = decideAll(heard, current.facts, refuted);
    const calibre = this.calibreNow(b.calibre_uuid);
    const yours = new Set(
      yoursOf(this.db, this.deps.libraryId, b.calibre_uuid).map((y) => y.field),
    );
    const changes = changesOf(decisions, calibre, yours, current.facts);
    this.db
      .prepare(
        `UPDATE en4_books SET state = 'decided', inputs_json = ?, heard_json = ?, decision_json = ?,
           changes_json = ?, error = NULL, updated_at = ? WHERE library_id = ? AND calibre_uuid = ?`,
      )
      .run(
        JSON.stringify(current),
        JSON.stringify(heard.map((h) => ({ ...h, step: undefined }))),
        JSON.stringify(decisions),
        JSON.stringify(changes),
        nowMs(),
        this.deps.libraryId,
        b.calibre_uuid,
      );
  }

  /** The changes per field (automatic and review). */
  private tally(p: En4Progress): void {
    const changes: Partial<Record<En4ChangeField, number>> = {};
    const review: Partial<Record<En4ChangeField, number>> = {};
    const rows = this.db
      .prepare(
        `SELECT changes_json FROM en4_books WHERE library_id = ? AND state = 'decided' AND changes_json IS NOT NULL
           AND calibre_uuid NOT IN (SELECT value FROM json_each(?))`,
      )
      .all(this.deps.libraryId, this.heldJson()) as { changes_json: string }[];
    for (const r of rows) {
      for (const c of JSON.parse(r.changes_json) as En4Change[]) {
        changes[c.field] = (changes[c.field] ?? 0) + 1;
        if (c.review) review[c.field] = (review[c.field] ?? 0) + 1;
      }
    }
    p.changes = changes;
    p.review = review;
  }

  /** Calibre's current values of a book (the snapshot read last; illustrators null: no column). */
  calibreNow(uuid: string): CalibreNow & { illustrators: string[] | null } {
    const book = this.books?.get(uuid);
    return {
      title: book?.book.title ?? '',
      authors: book?.book.authors ?? [],
      series: book?.extras?.series ?? null,
      seriesIndex: book?.extras?.seriesIndex ?? null,
      publisher: book?.book.publisher ?? null,
      identifiers: book?.book.identifiers ?? {},
      illustrators: book ? book.book.illustrators : null,
    };
  }

  /**
   * Part E: the books of the library that hold each store id now (`key
value`, the ISBN as
   * ISBN-13), from the snapshot read last. An id another book holds is never added (shared ids:
   * the same id only on the same book).
   */
  identifierHolders(): Map<string, Set<string>> {
    const out = new Map<string, Set<string>>();
    for (const [uuid, b] of this.books ?? new Map()) {
      for (const [k, raw] of Object.entries(b.book.identifiers as Record<string, string>)) {
        const v = k === 'isbn' ? to13(raw) || raw : raw.trim().toLowerCase();
        if (!v) continue;
        const key = `${k}
${v}`;
        let set = out.get(key);
        if (!set) out.set(key, (set = new Set()));
        set.add(uuid);
      }
    }
    return out;
  }

  /** Part E: the English labeled books file (part B's), for the AI check's gate. */
  labelsFile(): string | null {
    return this.deps.labelsFile();
  }

  /** Part E: reads the snapshot's books when they are not read yet or a newer snapshot is there. */
  async readBooks(): Promise<void> {
    await this.loadBooks();
  }

  /**
   * Part E: what the AI check reads of a decided book (null when it is not decided, or no longer
   * in the snapshot). `readBooks` first.
   */
  aiContext(uuid: string): En4AiContext | null {
    const r = this.db
      .prepare(
        `SELECT calibre_id, inputs_json, heard_json, decision_json FROM en4_books
         WHERE library_id = ? AND calibre_uuid = ? AND state = 'decided'`,
      )
      .get(this.deps.libraryId, uuid) as
      | {
          calibre_id: number;
          inputs_json: string | null;
          heard_json: string | null;
          decision_json: string | null;
        }
      | undefined;
    if (!r || !r.inputs_json || !r.decision_json || !this.books?.has(uuid)) return null;
    const ev = loadEvidence(this.db, this.deps.libraryId, uuid);
    const text = this.db
      .prepare(
        `SELECT chars, image_entries FROM text_facts WHERE library_id = ? AND calibre_uuid = ?
         ORDER BY calibre_id DESC LIMIT 1`,
      )
      .get(this.deps.libraryId, uuid) as
      | { chars: number | null; image_entries: number | null }
      | undefined;
    return {
      calibreId: r.calibre_id,
      inputs: JSON.parse(r.inputs_json) as EnInputs,
      heard: r.heard_json ? (JSON.parse(r.heard_json) as EnHeard[]) : [],
      decisions: JSON.parse(r.decision_json) as EnDecisions,
      calibre: this.calibreNow(uuid),
      creators: (ev?.file?.en?.creators ?? []).map((c) => ({ name: c.name, role: c.role ?? null })),
      text: text ? { chars: text.chars, images: text.image_entries } : null,
      yours: new Set(yoursOf(this.db, this.deps.libraryId, uuid).map((y) => y.field)),
    };
  }

  /** A book's decided values and changes (for the card and the gate). */
  bookResult(
    uuid: string,
  ): { decisions: EnDecisions | null; changes: En4Change[]; state: string } | null {
    const r = this.db
      .prepare(
        'SELECT state, decision_json, changes_json FROM en4_books WHERE library_id = ? AND calibre_uuid = ?',
      )
      .get(this.deps.libraryId, uuid) as
      | { state: string; decision_json: string | null; changes_json: string | null }
      | undefined;
    if (!r) return null;
    return {
      state: r.state,
      decisions: r.decision_json ? (JSON.parse(r.decision_json) as EnDecisions) : null,
      changes: r.changes_json ? (JSON.parse(r.changes_json) as En4Change[]) : [],
    };
  }
}
