/**
 * The editions of a book in other languages and its manga adaptations
 * (docs/design/ln-original-links.md). Rebuilt from the keys after every index and when an answer
 * it asked for arrives; nothing is written to Calibre.
 *
 * - edition_members: the books of one volume across languages (grp), each with how it joined.
 * - edition_keys: an English book's RanobeDB book and Goodreads original title (the "not in the
 *   library" line reads them).
 * - edition_manga: a novel series and the manga series that adapts it (opened as series pages).
 * - edition_requests: RanobeDB answers asked for through the cleanup's fetch queue.
 *
 * The catalog is read a page at a time with a turn of the event loop between pages, and cached
 * answers are read off the loop (the server's stalls: a library-wide step never holds the thread).
 */
import { canonicalTag, namesJson } from '../cleanup/stage5/tag-names';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { brotliDecompress, brotliDecompressSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import type Database from 'better-sqlite3';
import type { FetchQueue } from '../cleanup/stage4/queue';
import {
  bookwalkerOriginalCredits,
  goodreadsOriginalTitle,
  isbn13,
  japaneseBooksOf,
  japaneseByTitle,
  japaneseIndex,
  japaneseScript,
  mangaAdaptations,
  normTitle,
  parseRdbBook,
  parseRdbSearch,
  rdbIsEnglishBook,
  searchPicks,
  type EnglishBook,
  type JapaneseBook,
  type RdbBookInfo,
  type SeriesFacts,
} from './rules';

const unbrotli = promisify(brotliDecompress);

/** Lower than every cleanup request and the store ratings' refresher. */
export const EDITION_PRIORITY = -6;
const PAGE = 2000;
const REBUILD_WAIT_MS = 60_000;

const MANGA_TAGS = new Set(['マンガ', 'Manga']);
const IMAGE_TAGS = new Set(['画像のみ', 'Image only']);
const TEXT_TAGS = new Set(['ライトノベル', '小説', 'Light novel', 'Novel']);
const NONFICTION_TAGS = new Set(['Nonfiction', 'ノンフィクション']);

interface Options {
  db: Database.Database;
  cacheDir: string | null;
  queue: () => FetchQueue | null;
  now?: () => number;
  log?: (line: string) => void;
}

interface CatalogRow {
  id: string;
  library_id: string;
  title: string;
  series_id: number | null;
  series_name: string | null;
  series_index: number | null;
  lang: string;
}

interface Book extends CatalogRow {
  authors: string[];
  tags: Set<string>;
  ids: Map<string, string>;
}

export interface EditionBook {
  id: string;
  title: string;
  libraryId: string;
  lang: string;
}

export interface EditionSeries {
  name: string;
  libraryId: string;
}

export interface EditionsAnswer {
  /** This book's own kind: its library's language, or 'manga'. */
  kind: string;
  /** Every other edition of this volume, with its language. */
  books: EditionBook[];
  /** Manga series adapting this book's work (a novel or a translation). */
  manga: EditionSeries[];
  /** For a manga: the novel series it adapts, and that work's series in other languages. */
  novels: (EditionSeries & { lang: string })[];
  /** Editions the library lacks, from RanobeDB (the global setting shows them). */
  missing: { lang: string; title: string }[];
}

const langOf = (code: string | null | undefined): string =>
  (code ?? '').trim().toLowerCase().slice(0, 2) || 'ja';

export class EditionLinks {
  private readonly db: Database.Database;
  private readonly cacheDir: string | null;
  private readonly queue: () => FetchQueue | null;
  private readonly now: () => number;
  private readonly log: (line: string) => void;
  private timer: NodeJS.Timeout | null = null;
  private building: Promise<void> | null = null;
  private again = false;
  private stopped = false;
  private readonly missingCache = new Map<number, RdbBookInfo | null>();

  constructor(opts: Options) {
    this.db = opts.db;
    this.cacheDir = opts.cacheDir;
    this.queue = opts.queue;
    this.now = opts.now ?? Date.now;
    this.log = opts.log ?? ((l) => console.log(l));
  }

  start(): void {
    this.stopped = false;
    this.schedule(30_000);
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  /** After an index: build again once things are quiet. */
  wake(): void {
    this.schedule(REBUILD_WAIT_MS);
  }

  /** The fetch queue answered something: build again when one of ours is among them. */
  answerArrived(): void {
    const q = this.queue();
    if (!q) return;
    const rows = this.db.prepare('SELECT request_id FROM edition_requests').all() as {
      request_id: number;
    }[];
    for (const r of rows) {
      const s = q.requestState(r.request_id);
      if (s !== 'queued' && s !== 'leased') {
        this.schedule(REBUILD_WAIT_MS);
        return;
      }
    }
  }

  private schedule(ms: number): void {
    if (this.stopped) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.rebuild().catch((err) => console.error('Editions: the build failed:', err));
    }, ms);
    this.timer.unref?.();
  }

  /** Builds every link again (one at a time; a call while one runs builds once more after it). */
  rebuild(): Promise<void> {
    if (this.building) {
      this.again = true;
      return this.building;
    }
    this.building = (async () => {
      try {
        do {
          this.again = false;
          await this.buildOnce();
        } while (this.again && !this.stopped);
      } finally {
        this.building = null;
      }
    })();
    return this.building;
  }

  // ------------------------------------------------------------------ reading

  private async readCatalog(): Promise<Book[]> {
    const books = new Map<string, Book>();
    const rows = this.db.prepare(
      `SELECT b.id, b.library_id, b.title, b.series_id, s.name AS series_name, b.series_index,
              l.language AS lang
         FROM books b
         JOIN libraries l ON l.id = b.library_id AND l.enabled = 1
         LEFT JOIN series s ON s.id = b.series_id
        WHERE b.id > ?
          AND EXISTS (SELECT 1 FROM book_sources bs WHERE bs.book_id = b.id
                        AND bs.kind IN ('calibre', 'upload') AND bs.missing_at IS NULL)
        ORDER BY b.id LIMIT ${PAGE}`,
    );
    let after = '';
    for (;;) {
      const page = rows.all(after) as CatalogRow[];
      if (page.length === 0) break;
      for (const r of page)
        books.set(r.id, {
          ...r,
          lang: langOf(r.lang),
          authors: [],
          tags: new Set(),
          ids: new Map(),
        });
      after = page[page.length - 1].id;
      await turn();
    }
    const ids = [...books.keys()];
    const authors = this.db.prepare(
      `SELECT ba.book_id, a.name FROM book_authors ba JOIN authors a ON a.id = ba.author_id
        WHERE ba.book_id >= ? AND ba.book_id <= ? ORDER BY ba.book_id, ba.position`,
    );
    const tags = this.db.prepare(
      `SELECT bt.book_id, t.name FROM book_tags bt JOIN tags t ON t.id = bt.tag_id
        WHERE bt.book_id >= ? AND bt.book_id <= ?`,
    );
    const idents = this.db.prepare(
      `SELECT book_id, type, value FROM book_identifiers WHERE book_id >= ? AND book_id <= ?`,
    );
    for (let i = 0; i < ids.length; i += PAGE) {
      const lo = ids[i];
      const hi = ids[Math.min(ids.length, i + PAGE) - 1];
      for (const r of authors.all(lo, hi) as { book_id: string; name: string }[])
        books.get(r.book_id)?.authors.push(r.name);
      for (const r of tags.all(lo, hi) as { book_id: string; name: string }[])
        books.get(r.book_id)?.tags.add(canonicalTag(r.name));
      for (const r of idents.all(lo, hi) as { book_id: string; type: string; value: string }[])
        books.get(r.book_id)?.ids.set(r.type, r.value);
      await turn();
    }
    return [...books.values()];
  }

  private cachePath(site: string, key: string): string | null {
    if (!this.cacheDir) return null;
    const h = createHash('sha256').update(`${site}\n${key}`).digest('hex');
    return path.join(this.cacheDir, 'cleanup', 'fetch', site, h.slice(0, 2), `${h}.br`);
  }

  /** A cached answer (read off the loop), or null when none is kept. */
  private async cached(site: string, key: string): Promise<string | null> {
    const f = this.cachePath(site, key);
    if (!f) return null;
    try {
      return (await unbrotli(await fs.promises.readFile(f))).toString('utf8');
    } catch {
      return null;
    }
  }

  private cachedSync(site: string, key: string): string | null {
    const f = this.cachePath(site, key);
    if (!f) return null;
    try {
      return brotliDecompressSync(fs.readFileSync(f)).toString('utf8');
    } catch {
      return null;
    }
  }

  /** Puts a RanobeDB request in the fetch queue (once; a known one is left as it is). */
  private ask(key: string, url: string): void {
    const q = this.queue();
    if (!q) return;
    const known = this.db
      .prepare('SELECT request_id FROM edition_requests WHERE site = ? AND key = ?')
      .get('ranobedb', key) as { request_id: number } | undefined;
    if (known) {
      const s = q.requestState(known.request_id);
      if (s === 'queued' || s === 'leased' || s === 'done' || s === 'gone') return;
    }
    const row = q.enqueue(
      { site: 'ranobedb', key, url, priority: EDITION_PRIORITY },
      null,
      this.now(),
    );
    this.db
      .prepare(
        `INSERT INTO edition_requests (site, key, request_id, asked_at) VALUES ('ranobedb', ?, ?, ?)
         ON CONFLICT(site, key) DO UPDATE SET request_id = excluded.request_id, asked_at = excluded.asked_at`,
      )
      .run(key, row.id, this.now());
  }

  /** A Goodreads page the store ratings read (its original title kept; they delete the page). */
  goodreadsPage(id: string, html: string | null, at: number): void {
    if (!html) return;
    const orig = goodreadsOriginalTitle(html, id);
    this.db
      .prepare(
        `INSERT INTO edition_goodreads (goodreads_id, original_title, read_at) VALUES (?, ?, ?)
         ON CONFLICT(goodreads_id) DO UPDATE SET original_title = excluded.original_title,
           read_at = excluded.read_at`,
      )
      .run(id, orig, at);
  }

  private goodreadsSaved(id: string): string | null {
    const r = this.db
      .prepare('SELECT original_title FROM edition_goodreads WHERE goodreads_id = ?')
      .get(id) as { original_title: string | null } | undefined;
    return r?.original_title ?? null;
  }

  // ------------------------------------------------------------------ building

  private async buildOnce(): Promise<void> {
    const started = this.now();
    const books = await this.readCatalog();
    const isManga = (b: Book) => [...b.tags].some((t) => MANGA_TAGS.has(t));
    const isImage = (b: Book) => [...b.tags].some((t) => IMAGE_TAGS.has(t));
    const isText = (b: Book) =>
      !isManga(b) && !isImage(b) && [...b.tags].some((t) => TEXT_TAGS.has(t));

    // The Japanese side (never a manga or a scan of pictures).
    const japanese: JapaneseBook[] = books
      .filter((b) => b.lang === 'ja' && !isImage(b))
      .map((b) => ({
        id: b.id,
        title: b.title,
        rdbIds: b.ids.has('ranobedb') ? [Number(b.ids.get('ranobedb'))].filter((n) => n > 0) : [],
        isbns: b.ids.has('isbn') ? [b.ids.get('isbn') as string] : [],
        manga: isManga(b),
      }));
    const ix = japaneseIndex(japanese);
    await turn();

    // English books: RanobeDB for light novels, Goodreads' original title for the others.
    const pairs: { en: string; ja: string; how: string }[] = [];
    const keys: { book: string; rdb: number | null; orig: string | null }[] = [];
    const english = books.filter((b) => b.lang === 'en' && !isManga(b));
    for (const b of english) {
      const eb: EnglishBook = {
        title: b.title,
        seriesIndex: b.series_index,
        isbns: b.ids.has('isbn') ? [b.ids.get('isbn') as string] : [],
      };
      // Goodreads first: the saved id's page as the store ratings last read it, else a cached
      // page (the saved id's, then an ISBN's); its work's original title is a Japanese book's.
      const gr = b.ids.get('goodreads') ?? null;
      let orig: string | null = gr ? this.goodreadsSaved(gr) : null;
      let html = !orig && gr ? await this.cached('goodreads', `show:${gr}`) : null;
      if (html) orig = goodreadsOriginalTitle(html, gr);
      const isbn = isbn13(eb.isbns[0]);
      if (!orig && isbn) {
        html = await this.cached('goodreads', `isbn:${isbn}`);
        // the page of an ISBN may be another edition of the same work: its work's title counts
        orig = html ? goodreadsOriginalTitle(html, null) : null;
      }
      let linked = false;
      if (orig && japaneseScript(orig))
        for (const j of japaneseByTitle(orig, ix)) {
          pairs.push({ en: b.id, ja: j.id, how: 'goodreads' });
          linked = true;
        }
      // Then RanobeDB, for every English book that isn't nonfiction (english-library's books
      // carry no light-novel tag: measured 2026-12-08, the Water Magician volumes have none).
      let rdb: RdbBookInfo | null = null;
      if (!linked && ![...b.tags].some((t) => NONFICTION_TAGS.has(t))) {
        let how = '';
        const search = await this.cached('ranobedb', `en-search:${b.title}`);
        if (search === null) {
          this.ask(
            `en-search:${b.title}`,
            `https://ranobedb.org/api/v0/books?q=${encodeURIComponent(b.title)}&limit=5`,
          );
        } else {
          for (const id of searchPicks(parseRdbSearch(search), eb)) {
            const body = await this.cached('ranobedb', `book:${id}`);
            if (body === null) {
              this.ask(`book:${id}`, `https://ranobedb.org/api/v0/book/${id}`);
              continue;
            }
            const info = parseRdbBook(body);
            const by = info ? rdbIsEnglishBook(info, eb) : null;
            if (info && by) {
              rdb = info;
              how = `ranobedb-${by}`;
              break;
            }
          }
        }
        if (rdb)
          for (const j of japaneseBooksOf(rdb, ix))
            pairs.push({ en: b.id, ja: j.book.id, how: `${how}+${j.how}` });
      }
      keys.push({ book: b.id, rdb: rdb?.id ?? null, orig });
      await turn();
    }

    // Groups: every book joined to the others through a pair (copies of one volume together).
    const parent = new Map<string, string>();
    const find = (x: string): string => {
      let r = x;
      while (parent.get(r) !== r) r = parent.get(r) as string;
      parent.set(x, r);
      return r;
    };
    const how = new Map<string, string>();
    for (const p of pairs) {
      for (const x of [p.en, p.ja]) if (!parent.has(x)) parent.set(x, x);
      parent.set(find(p.en), find(p.ja));
      how.set(p.ja, p.how);
      if (!how.has(p.en)) how.set(p.en, p.how);
    }

    // Manga adaptations, series to series.
    const seriesOf = (pick: (b: Book) => boolean) => {
      const m = new Map<string, SeriesFacts & { books: Book[] }>();
      for (const b of books) {
        if (b.lang !== 'ja' || b.series_id === null || !b.series_name || !pick(b)) continue;
        const k = `${b.library_id}\n${b.series_id}`;
        let s = m.get(k);
        if (!s) {
          s = {
            id: b.series_id,
            name: b.series_name,
            libraryId: b.library_id,
            authors: [],
            books: [],
          };
          m.set(k, s);
        }
        for (const a of b.authors) if (!s.authors.includes(a)) s.authors.push(a);
        s.books.push(b);
      }
      return [...m.values()];
    };
    const novels = seriesOf(isText);
    const mangas = seriesOf(isManga);
    // A same-name novel and manga with no shared author: their store pages' 原作 credits
    // (cached only), from the first volume whose page is cached and names them.
    const credit = async (s: (typeof novels)[number]) => {
      for (const v of s.books) {
        const bw = v.ids.get('bookwalker');
        if (!bw) continue;
        const html = await this.cached('bookwalker', `https://bookwalker.jp/de${bw}/`);
        const credits = html ? bookwalkerOriginalCredits(html) : [];
        if (credits.length) {
          s.originalCredits = credits;
          return;
        }
      }
    };
    const novelKeys = new Set(novels.map((n) => normTitle(n.name)));
    const mangaNames = new Set(mangas.map((m) => normTitle(m.name)));
    for (const m of mangas) if (novelKeys.has(normTitle(m.name))) await credit(m);
    for (const n of novels) if (mangaNames.has(normTitle(n.name))) await credit(n);
    const manga = mangaAdaptations(novels, mangas);
    await turn();

    this.db.transaction(() => {
      this.db.prepare('DELETE FROM edition_members').run();
      this.db.prepare('DELETE FROM edition_keys').run();
      this.db.prepare('DELETE FROM edition_manga').run();
      const member = this.db.prepare(
        'INSERT INTO edition_members (book_id, grp, how) VALUES (?, ?, ?)',
      );
      for (const id of parent.keys()) member.run(id, find(id), how.get(id) ?? '');
      const key = this.db.prepare(
        'INSERT INTO edition_keys (book_id, rdb_id, original_title) VALUES (?, ?, ?)',
      );
      for (const k of keys) if (k.rdb !== null || k.orig) key.run(k.book, k.rdb, k.orig);
      const mg = this.db.prepare(
        `INSERT OR IGNORE INTO edition_manga
           (novel_library_id, novel_series_id, manga_library_id, manga_series_id, how)
         VALUES (?, ?, ?, ?, ?)`,
      );
      for (const p of manga)
        mg.run(p.novel.libraryId, p.novel.id, p.manga.libraryId, p.manga.id, p.how);
      this.db
        .prepare(
          `INSERT INTO edition_state (id, built_at, members, manga) VALUES (1, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET built_at = excluded.built_at,
             members = excluded.members, manga = excluded.manga`,
        )
        .run(this.now(), parent.size, manga.length);
    })();
    this.missingCache.clear();
    this.log(
      `Editions: ${parent.size} books in ${new Set([...parent.keys()].map(find)).size} volumes ` +
        `across languages, ${manga.length} manga series (${Math.round((this.now() - started) / 1000)} s)`,
    );
  }

  // ------------------------------------------------------------------ the book page

  editionsOf(bookId: string): EditionsAnswer | null {
    const me = this.db
      .prepare(
        `SELECT b.id, b.library_id, b.series_id, l.language AS lang,
                EXISTS (SELECT 1 FROM book_tags bt JOIN tags t ON t.id = bt.tag_id
                         WHERE bt.book_id = b.id AND t.name IN (SELECT value FROM json_each(@manga))) AS manga
           FROM books b JOIN libraries l ON l.id = b.library_id WHERE b.id = @id`,
      )
      .get({ id: bookId, manga: namesJson('マンガ', 'Manga') }) as
      | {
          id: string;
          library_id: string;
          series_id: number | null;
          lang: string | null;
          manga: number;
        }
      | undefined;
    if (!me) return null;
    const kind = me.manga ? 'manga' : langOf(me.lang);
    const present = `EXISTS (SELECT 1 FROM book_sources bs WHERE bs.book_id = b.id
                       AND bs.kind IN ('calibre', 'upload') AND bs.missing_at IS NULL)`;
    const others = this.db
      .prepare(
        `SELECT b.id, b.title, b.library_id AS libraryId, l.language AS lang, b.series_id AS seriesId
           FROM edition_members m
           JOIN edition_members o ON o.grp = m.grp AND o.book_id <> m.book_id
           JOIN books b ON b.id = o.book_id
           JOIN libraries l ON l.id = b.library_id AND l.enabled = 1
          WHERE m.book_id = ? AND ${present}
          ORDER BY l.language, b.title, b.id`,
      )
      .all(bookId) as (EditionBook & { seriesId: number | null })[];
    const books = others.map((o) => ({
      id: o.id,
      title: o.title,
      libraryId: o.libraryId,
      lang: langOf(o.lang),
    }));

    // The novel series of this work: the book's own (Japanese), else its Japanese edition's.
    const novelSeries = new Set<string>();
    if (!me.manga && me.series_id !== null && kind === 'ja')
      novelSeries.add(`${me.library_id}\n${me.series_id}`);
    for (const o of others)
      if (langOf(o.lang) === 'ja' && o.seriesId !== null)
        novelSeries.add(`${o.libraryId}\n${o.seriesId}`);
    const seriesName = this.db.prepare('SELECT name FROM series WHERE id = ?');
    const manga: EditionSeries[] = [];
    const mangaOf = this.db.prepare(
      `SELECT manga_library_id AS lib, manga_series_id AS sid FROM edition_manga
        WHERE novel_library_id = ? AND novel_series_id = ?`,
    );
    for (const k of novelSeries) {
      const [lib, sid] = k.split('\n');
      for (const r of mangaOf.all(lib, Number(sid)) as { lib: string; sid: number }[]) {
        const n = seriesName.get(r.sid) as { name: string } | undefined;
        if (n && !manga.some((x) => x.name === n.name && x.libraryId === r.lib))
          manga.push({ name: n.name, libraryId: r.lib });
      }
    }

    // A manga: the novel series it adapts, and that series' editions in other languages.
    const novels: (EditionSeries & { lang: string })[] = [];
    if (me.manga && me.series_id !== null) {
      const rows = this.db
        .prepare(
          `SELECT novel_library_id AS lib, novel_series_id AS sid FROM edition_manga
            WHERE manga_library_id = ? AND manga_series_id = ?`,
        )
        .all(me.library_id, me.series_id) as { lib: string; sid: number }[];
      for (const r of rows) {
        const n = seriesName.get(r.sid) as { name: string } | undefined;
        if (!n) continue;
        novels.push({ name: n.name, libraryId: r.lib, lang: 'ja' });
        const tr = this.db
          .prepare(
            `SELECT DISTINCT s.name, ob.library_id AS lib, l.language AS lang
               FROM books b
               JOIN edition_members m ON m.book_id = b.id
               JOIN edition_members o ON o.grp = m.grp AND o.book_id <> b.id
               JOIN books ob ON ob.id = o.book_id
               JOIN series s ON s.id = ob.series_id
               JOIN libraries l ON l.id = ob.library_id AND l.enabled = 1
              WHERE b.library_id = ? AND b.series_id = ?`,
          )
          .all(r.lib, r.sid) as { name: string; lib: string; lang: string | null }[];
        for (const t of tr)
          if (
            langOf(t.lang) !== 'ja' &&
            !novels.some((x) => x.name === t.name && x.libraryId === t.lib)
          )
            novels.push({ name: t.name, libraryId: t.lib, lang: langOf(t.lang) });
      }
    }

    return { kind, books, manga, novels, missing: this.missingOf(bookId, kind, books) };
  }

  /** Editions RanobeDB knows that the library lacks (from cached answers only). */
  private missingOf(
    bookId: string,
    kind: string,
    books: EditionBook[],
  ): { lang: string; title: string }[] {
    let rdbId: number | null = null;
    if (kind === 'ja') {
      const r = this.db
        .prepare(`SELECT value FROM book_identifiers WHERE book_id = ? AND type = 'ranobedb'`)
        .get(bookId) as { value: string } | undefined;
      rdbId = r ? Number(r.value) || null : null;
    } else if (kind === 'en') {
      const r = this.db.prepare('SELECT rdb_id FROM edition_keys WHERE book_id = ?').get(bookId) as
        | { rdb_id: number | null }
        | undefined;
      rdbId = r?.rdb_id ?? null;
    }
    if (rdbId === null) return [];
    let info = this.missingCache.get(rdbId);
    if (info === undefined) {
      const body = this.cachedSync('ranobedb', `book:${rdbId}`);
      info = body ? parseRdbBook(body) : null;
      this.missingCache.set(rdbId, info);
    }
    if (!info) return [];
    const want = kind === 'ja' ? 'en' : 'ja';
    if (books.some((b) => b.lang === want)) return [];
    const rel =
      want === 'ja'
        ? (info.jaTitle ?? info.releases.find((r) => r.lang === 'ja')?.title ?? null)
        : (info.releases.find((r) => r.lang === 'en')?.title ?? null);
    return rel ? [{ lang: want, title: rel }] : [];
  }
}

function turn(): Promise<void> {
  return new Promise((r) => setImmediate(r));
}
