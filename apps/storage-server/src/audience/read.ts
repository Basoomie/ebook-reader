/**
 * Reads what the audience rules need (rules.ts): the books from ttsu.db and the cleanup's saved
 * answers from cleanup.db and its page cache, all read only. Runs in the worker (worker.ts).
 *
 * A record or page is read once: its facts are kept in ttsu.db `audience_facts` under a stamp
 * that changes with it, so a run after an index reads only what is new. Without cleanup.db the
 * books' own BL / TL genre is the only clue.
 */
import { pushTag } from '../cleanup/stage5/tag-names';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { brotliDecompress, gunzipSync } from 'node:zlib';
import type Database from 'better-sqlite3';
import {
  bookwalkerFacts,
  malFacts,
  onlineFacts,
  stage5Facts,
  type BookwalkerFacts,
  type OnlineFacts,
  type Stage5Facts,
} from './clues';
import { isText, type AudienceBook, type WorkFacts } from './rules';

const unbrotli = promisify(brotliDecompress);

/** Raise when clues.ts reads something else out of a page or record: they are read again. */
export const FACTS_VERSION = 1;
export type FactKind = 'bw' | 'mal' | 'online' | 'stage5';
export interface Fact {
  kind: FactKind;
  key: string;
  stamp: string;
  data: string;
}

/** Facts sent to be saved at a time. */
const SAVE = 500;
/** Pages read at once. */
const PAGES = 8;

export interface ReadDeps {
  ttsu: Database.Database;
  cleanup: Database.Database | null;
  /** CACHE_DIR/cleanup, where the fetch queue's answers are. */
  cache: string | null;
  save: (facts: Fact[]) => void;
  /** Novels' clues too (scripts/audience-labels.ts learns the imprints from them). */
  novels?: boolean;
  /** Look for records rewritten in place too (the first run, then once a day). */
  full?: boolean;
  /** Pages read at once. */
  pages?: number;
  progress?: (done: number, total: number) => void;
  /** Instead of the checked list (tests). */
  list?: ReadonlyMap<string, 1 | 2>;
}

interface SourceRow {
  id: string;
  uuid: string | null;
}

interface BookRow {
  id: string;
  library_id: string;
  title: string;
  series_id: number | null;
  series: string | null;
  publisher: string | null;
  language: string | null;
}

/** Every present book with its tags, authors and BOOK☆WALKER id (its clues come later). */
export function readBooks(db: Database.Database): AudienceBook[] {
  const books = new Map<string, AudienceBook>();
  for (const r of db
    .prepare(
      `SELECT b.id, b.library_id, b.title, b.series_id, s.name AS series, b.publisher, b.language
         FROM books b LEFT JOIN series s ON s.id = b.series_id
        WHERE EXISTS (SELECT 1 FROM book_sources bs WHERE bs.book_id = b.id
                        AND bs.kind IN ('calibre', 'upload') AND bs.missing_at IS NULL)`,
    )
    .iterate() as Iterable<BookRow>)
    books.set(r.id, {
      id: r.id,
      series: r.series ? `${r.library_id}:${r.series_id}` : null,
      seriesName: r.series || null,
      title: r.title,
      publisher: r.publisher,
      english: (r.language ?? '').startsWith('en'),
      tags: [],
      authors: [],
      bookwalker: null,
      online: null,
      stage5: null,
      page: null,
    });
  const push = (sql: string, put: (b: AudienceBook, v: string) => void) => {
    for (const [id, v] of db.prepare(sql).raw().iterate() as Iterable<[string, string]>) {
      const b = books.get(id);
      if (b) put(b, v);
    }
  };
  push('SELECT bt.book_id, t.name FROM book_tags bt JOIN tags t ON t.id = bt.tag_id', (b, v) =>
    pushTag(b.tags as string[], v),
  );
  push(
    `SELECT ba.book_id, a.name FROM book_authors ba JOIN authors a ON a.id = ba.author_id
      ORDER BY ba.book_id, ba.position`,
    (b, v) => void (b.authors as string[]).push(v),
  );
  push(
    "SELECT book_id, value FROM book_identifiers WHERE type = 'bookwalker'",
    (b, v) => void (b.bookwalker = v),
  );
  return [...books.values()];
}

/** The facts kept so far, by kind and key. */
function savedFacts(db: Database.Database): Map<string, { stamp: string; data: string }> {
  const out = new Map<string, { stamp: string; data: string }>();
  for (const f of db
    .prepare('SELECT kind, key, stamp, data FROM audience_facts')
    .iterate() as Iterable<Fact>)
    out.set(`${f.kind}\n${f.key}`, { stamp: f.stamp, data: f.data });
  return out;
}

interface Want {
  kind: FactKind;
  key: string;
  stamp: string;
  read: () => Promise<unknown> | unknown;
}

class Facts {
  private readonly saved: Map<string, { stamp: string; data: string }>;

  constructor(private readonly deps: ReadDeps) {
    this.saved = savedFacts(deps.ttsu);
  }

  get<T>(kind: FactKind, key: string): T | null {
    const f = this.saved.get(`${kind}\n${key}`);
    return f ? (JSON.parse(f.data) as T) : null;
  }

  stamp(kind: FactKind, key: string): string | undefined {
    return this.saved.get(`${kind}\n${key}`)?.stamp;
  }

  /** Reads the ones whose record changed. One that can't be read keeps its last facts. */
  async update(wants: Want[]): Promise<void> {
    const due = wants.filter((w) => this.saved.get(`${w.kind}\n${w.key}`)?.stamp !== w.stamp);
    let next = 0;
    let done = 0;
    let out: Fact[] = [];
    const flush = () => {
      if (out.length > 0) this.deps.save(out);
      out = [];
    };
    const one = async () => {
      while (next < due.length) {
        const w = due[next++];
        let data: string | null = null;
        try {
          data = JSON.stringify(await w.read());
        } catch {
          // The page isn't in the cache (or a record is damaged): tried again with the next run.
        }
        if (data !== null) {
          this.saved.set(`${w.kind}\n${w.key}`, { stamp: w.stamp, data });
          out.push({ kind: w.kind, key: w.key, stamp: w.stamp, data });
          if (out.length >= SAVE) flush();
        }
        done += 1;
        if (done % 100 === 0) this.deps.progress?.(done, due.length);
      }
    };
    await Promise.all(Array.from({ length: this.deps.pages ?? PAGES }, one));
    flush();
  }
}

const unzip = (b: Buffer): unknown => JSON.parse(gunzipSync(b).toString('utf8'));

/** Each manga work's catalog answers, with the MyAnimeList page to read. */
function readWorks(db: Database.Database): Map<string, WorkFacts & { malId: number | null }> {
  const out = new Map<string, WorkFacts & { malId: number | null }>();
  for (const r of db
    .prepare('SELECT unit_key, result_json FROM manga_catalog_units WHERE result_json IS NOT NULL')
    .iterate() as Iterable<{ unit_key: string; result_json: string }>) {
    const j = JSON.parse(r.result_json) as {
      ani: { tags: { name: string; rank: number }[] } | null;
      mal: { id: number } | null;
      wiki: { genre: string | null } | null;
    };
    out.set(r.unit_key, {
      ani: j.ani ? Object.fromEntries(j.ani.tags.map((t) => [t.name, t.rank])) : null,
      mal: [],
      wiki: j.wiki?.genre ?? null,
      malId: j.mal?.id ?? null,
    });
  }
  return out;
}

/** The books with their clues, and the manga works' answers. */
export async function readLibrary(
  deps: ReadDeps,
): Promise<{ books: AudienceBook[]; works: Map<string, WorkFacts> }> {
  const { ttsu, cleanup, cache } = deps;
  const books = readBooks(ttsu);
  if (!cleanup) return { books, works: new Map() };
  const facts = new Facts(deps);
  const byId = new Map(books.map((b) => [b.id, b]));
  const uuids = new Map<string, AudienceBook[]>();
  for (const r of ttsu
    .prepare(
      `SELECT book_id AS id, calibre_uuid AS uuid FROM book_sources
        WHERE missing_at IS NULL AND calibre_uuid IS NOT NULL`,
    )
    .iterate() as Iterable<SourceRow>) {
    const b = byId.get(r.id);
    // Only a light novel's or manga's answer needs clues (a BL novel's comes from its genre).
    if (!b || !r.uuid) continue;
    if (!isText(b) && !(deps.novels && b.tags.includes('小説'))) continue;
    const list = uuids.get(r.uuid);
    if (list) list.push(b);
    else uuids.set(r.uuid, [b]);
  }

  // Which records there are comes from the indexes alone. A record rewritten in place keeps its
  // row: only a full run looks at its size, which costs as much as reading it (0.5 ms on a disk).
  const wants: Want[] = [];
  const records = (
    kind: FactKind,
    table: string,
    blob: string,
    rows: Iterable<[string, number]>,
  ) => {
    const read = kind === 'online' ? onlineFacts : stage5Facts;
    const size = cleanup.prepare(`SELECT length(${blob}) FROM ${table} WHERE rowid = ?`).pluck();
    const data = cleanup.prepare(`SELECT ${blob} FROM ${table} WHERE rowid = ?`).pluck();
    // A book moved to another library has a record in both: the newest one counts.
    const newest = new Map([...rows].sort((a, b) => a[1] - b[1]));
    for (const [uuid, row] of [...newest].sort((a, b) => a[1] - b[1])) {
      if (!uuids.has(uuid)) continue;
      const start = `${FACTS_VERSION}:${row}:`;
      const known = facts.stamp(kind, uuid);
      if (!deps.full && known?.startsWith(start)) continue;
      wants.push({
        kind,
        key: uuid,
        stamp: `${start}${size.get(row) as number}`,
        read: () => read(unzip(data.get(row) as Buffer) as never),
      });
    }
  };
  records(
    'online',
    'evidence_records',
    'data',
    cleanup
      .prepare("SELECT calibre_uuid, rowid FROM evidence_records WHERE kind = 'online'")
      .raw()
      .all() as [string, number][],
  );
  records(
    'stage5',
    'ai_items',
    'evidence',
    (
      cleanup
        .prepare("SELECT item_key, rowid FROM ai_items WHERE stage IN ('calibre5', 'calibre5en')")
        .raw()
        .all() as [string, number][]
    ).map(([key, row]) => [key.slice(key.indexOf(':') + 1), row]),
  );
  await facts.update(wants);
  for (const [uuid, list] of uuids)
    for (const b of list) {
      b.online = facts.get<OnlineFacts>('online', uuid) ?? b.online;
      b.stage5 = facts.get<Stage5Facts>('stage5', uuid) ?? b.stage5;
    }

  // The store pages those records name, from the fetch queue's cache.
  const pages: Want[] = [];
  const request = cleanup.prepare(
    `SELECT cache_file AS file, finished_at AS at FROM fetch_requests
      WHERE site = ? AND key = ? AND state = 'done' AND cache_file IS NOT NULL`,
  );
  const page = (kind: FactKind, site: string, key: string, read: (html: string) => unknown) => {
    const r = request.get(site, key) as { file: string; at: number } | undefined;
    if (!r || !cache) return;
    pages.push({
      kind,
      key,
      stamp: `${FACTS_VERSION}:${r.at}`,
      read: async () =>
        read((await unbrotli(await fs.promises.readFile(path.join(cache, r.file)))).toString()),
    });
  };
  const works = readWorks(cleanup);
  const wanted = new Set<string>();
  for (const b of books) if (b.online?.url && b.bookwalker !== null) wanted.add(b.online.url);
  for (const url of wanted) page('bw', 'bookwalker', url, bookwalkerFacts);
  const malKey = (id: number) => `manga:${id}`;
  const malIds = new Set([...works.values()].flatMap((w) => (w.malId === null ? [] : [w.malId])));
  for (const id of malIds) page('mal', 'myanimelist', malKey(id), malFacts);
  await facts.update(pages);
  for (const b of books)
    if (b.online?.url && b.bookwalker !== null)
      b.page = facts.get<BookwalkerFacts>('bw', b.online.url);
  for (const w of works.values())
    if (w.malId !== null)
      (w as { mal: readonly string[] }).mal = facts.get<string[]>('mal', malKey(w.malId)) ?? [];
  return { books, works };
}
