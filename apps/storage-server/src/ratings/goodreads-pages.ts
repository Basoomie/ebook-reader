/**
 * The English cleanup's cached Goodreads pages, by the book each page is about (2026-12-09).
 *
 * Part D asks Goodreads by ISBN only (`isbn:<isbn>`, stage4/en/analysis.ts), and by every ISBN it
 * heard of a book: the book's own and those another record (Amazon's, Google's) gives. A book's
 * saved Goodreads id is then often the book of a page asked by an ISBN Calibre doesn't carry, so
 * the first fill's keys (`show:<id>`, the book's Calibre ISBNs) missed 168 of english-library's
 * 365 saved ids whose page was in the cache. This index finds a saved id's page wherever it was
 * asked: each page is named by its own `getBookByLegacyId` argument, and `parseGoodreadsRating`
 * still reads a page only when its book is the saved id's.
 *
 * A page found only this way is taken when the book's own facts agree with it (`indexedPageFits`):
 * a page at the book's own keys (its Calibre ISBNs) in the same Goodreads work, or, with none, a
 * title that is the book's, with or without a subtitle that names no other edition. Measured on
 * the 168: it holds Reality Transurfing 4 (saved id: volume 5) and How to Win Friends (saved id:
 * the 2022 rewrite, another work), and 6 more whose own facts can't confirm the page.
 *
 * Built off the event loop's long paths: the folder is listed and each new or changed file read
 * and decompressed asynchronously, a turn between files; a file seen before with the same size and
 * time is not read again.
 */
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { brotliDecompress } from 'node:zlib';

const unbrotli = promisify(brotliDecompress);
const nextTurn = () => new Promise<void>((r) => setImmediate(r));

/** The book a Goodreads page is about: the argument of its `getBookByLegacyId` query. */
const BOOK_ID_RE = /getBookByLegacyId\(\{\\"legacyId\\":\\"(\d+)\\"\}\)/;

export function goodreadsPageBookId(html: string): string | null {
  const m = BOOK_ID_RE.exec(html);
  return m ? m[1] : null;
}

/** What the index keeps of a page: its book, the book's work and title (null: not read). */
export interface GoodreadsPageFacts {
  id: string;
  work: string | null;
  title: string | null;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null;

export function goodreadsPageFacts(html: string): GoodreadsPageFacts | null {
  const id = goodreadsPageBookId(html);
  if (!id) return null;
  let work: string | null = null;
  let title: string | null = null;
  const data = /<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/.exec(html);
  try {
    const state = data
      ? (JSON.parse(data[1]) as { props?: { pageProps?: { apolloState?: unknown } } }).props
          ?.pageProps?.apolloState
      : undefined;
    const root = isObj(state) && isObj(state.ROOT_QUERY) ? state.ROOT_QUERY : null;
    const key = root && Object.keys(root).find((k) => k.startsWith('getBookByLegacyId'));
    const ref = root && key && isObj(root[key]) ? root[key].__ref : undefined;
    const book = isObj(state) && typeof ref === 'string' ? state[ref] : undefined;
    if (isObj(state) && isObj(book) && String(book.legacyId) === id) {
      if (typeof book.titleComplete === 'string') title = book.titleComplete;
      else if (typeof book.title === 'string') title = book.title;
      const workRef = isObj(book.work) ? book.work.__ref : undefined;
      const w = typeof workRef === 'string' ? state[workRef] : undefined;
      if (isObj(w) && w.legacyId != null) work = String(w.legacyId);
    }
  } catch {
    // facts unread: the page fits only through its title or work, so it is held
  }
  return { id, work, title };
}

/**
 * The title on a page Goodreads answered a saved id with when it has merged that id into another
 * (its `getBookByLegacyId` query names the saved id, the book carries another): 35011549 is
 * 36294636 today. Null: not such a page. The caller checks the title against the book's own.
 */
export function goodreadsMergedTitle(html: string, savedId: string): string | null {
  if (goodreadsPageBookId(html) !== savedId) return null;
  const data = /<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/.exec(html);
  if (!data) return null;
  try {
    const state = (JSON.parse(data[1]) as { props?: { pageProps?: { apolloState?: unknown } } })
      .props?.pageProps?.apolloState;
    const root = isObj(state) && isObj(state.ROOT_QUERY) ? state.ROOT_QUERY : null;
    const key = root && Object.keys(root).find((k) => k.startsWith('getBookByLegacyId'));
    const ref = root && key && isObj(root[key]) ? root[key].__ref : undefined;
    const book = isObj(state) && typeof ref === 'string' ? state[ref] : undefined;
    if (!isObj(book) || book.legacyId == null || String(book.legacyId) === savedId) return null;
    const title = book.titleComplete ?? book.title;
    return typeof title === 'string' ? title : null;
  } catch {
    return null;
  }
}

/** Words that make a title another edition of the text (a rewrite, an abridgement…). */
const EDITION_WORDS =
  /\b(updated|revised|edition|abridged|unabridged|adapted|condensed|young readers?)\b/;

/**
 * A title's words for comparing: brackets, punctuation, a leading article and "and"/"&" aside
 * (Goodreads "Secret Door to Success" is Calibre's "The Secret Door to Success"; "Mind Control &
 * Brainwashing" its "Mind Control, Brainwashing").
 */
const titleKey = (t: string): string =>
  t
    .normalize('NFKD')
    .toLowerCase()
    .replace(/\([^)]*\)|\[[^\]]*\]/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(' ')
    .filter((w, i) => w !== 'and' && !(i === 0 && /^(?:the|a|an)$/.test(w)))
    .join(' ');

/**
 * A page's title as Goodreads writes it, in parts: a main title written twice ("Dark Psychology
 * and Manipulation: Dark Psychology and Manipulation: Discover…") once, and the words before and
 * after the one place Goodreads cut it short ("… Brainwashing. ... & Science of Persuasion…").
 * Null: cut in more than one place.
 */
function pageTitleParts(t: string): { head: string; tail: string } | null {
  const colon = t.split(':');
  const once =
    colon.length > 2 && titleKey(colon[0]) !== '' && titleKey(colon[0]) === titleKey(colon[1])
      ? [colon[0], ...colon.slice(2)].join(':')
      : t;
  const cut = once.split(/\s*(?:\.{3}|…)\s*/);
  if (cut.length > 2) return null;
  return { head: titleKey(cut[0]), tail: cut.length === 2 ? titleKey(cut[1]) : '' };
}

/**
 * Whether a saved id's page found only by the index fits the book: a page at the book's own keys
 * (`ownWorks`: their Goodreads works) in the same work; with none, a title of the book's that is
 * the page's, or one that starts the other at a word, the rest naming no other edition.
 */
export function indexedPageFits(
  page: GoodreadsPageFacts,
  ownWorks: (string | null)[],
  bookTitles: string[],
): boolean {
  const works = ownWorks.filter((w): w is string => !!w);
  if (works.length > 0) return page.work !== null && works.includes(page.work);
  if (!page.title) return false;
  const parts = pageTitleParts(page.title);
  if (!parts || !parts.head) return false;
  const p = parts.head;
  return bookTitles.some((t) => {
    const b = titleKey(t);
    if (!b) return false;
    if (parts.tail) {
      // Cut short: the book's title starts with the words before the cut and ends with those
      // after it, the words left out naming no other edition.
      if (b.length <= p.length + parts.tail.length + 1) return false;
      return (
        b.startsWith(p + ' ') &&
        b.endsWith(' ' + parts.tail) &&
        !EDITION_WORDS.test(b.slice(p.length, b.length - parts.tail.length))
      );
    }
    if (b === p) return true;
    const [short, long] = b.length < p.length ? [b, p] : [p, b];
    return long.startsWith(short + ' ') && !EDITION_WORDS.test(long.slice(short.length));
  });
}

/** The Goodreads queue site's folder under CACHE_DIR/cleanup (service.ts `fetchCacheFile`). */
const FOLDER = path.join('fetch', 'goodreads');

export class GoodreadsPages {
  /** Relative file -> what it was when read and the page's facts (null: no book named). */
  private readonly files = new Map<
    string,
    { size: number; mtime: number; facts: GoodreadsPageFacts | null }
  >();
  private busy: Promise<void> | null = null;
  private lookedAt = -Infinity;

  /**
   * Reads the files added or changed since the last look; one look at a time. With `maxAgeMs`, a
   * look finished less than that ago is enough.
   */
  refresh(root: string, maxAgeMs = 0): Promise<void> {
    if (this.busy) return this.busy;
    if (performance.now() - this.lookedAt < maxAgeMs) return Promise.resolve();
    this.busy = this.look(root).finally(() => {
      this.lookedAt = performance.now();
      this.busy = null;
    });
    return this.busy;
  }

  /** Every book id with a page, and its pages (relative to CACHE_DIR/cleanup). */
  byBook(): Map<string, string[]> {
    const out = new Map<string, string[]>();
    for (const [file, f] of this.files) {
      if (!f.facts) continue;
      const list = out.get(f.facts.id);
      if (list) list.push(file);
      else out.set(f.facts.id, [file]);
    }
    return out;
  }

  /** A page's facts by its file (undefined: not in the cache; null: no book named). */
  factsOf(file: string): GoodreadsPageFacts | null | undefined {
    const f = this.files.get(file);
    return f ? f.facts : undefined;
  }

  private async look(root: string): Promise<void> {
    const seen = new Set<string>();
    const top = path.join(root, FOLDER);
    let dirs: fs.Dirent[];
    try {
      dirs = await fs.promises.readdir(top, { withFileTypes: true });
    } catch {
      this.files.clear();
      return;
    }
    for (const d of dirs) {
      if (!d.isDirectory()) continue;
      let names: string[];
      try {
        names = await fs.promises.readdir(path.join(top, d.name));
      } catch {
        continue;
      }
      for (const name of names) {
        if (!name.endsWith('.br')) continue;
        const rel = path.join(FOLDER, d.name, name);
        seen.add(rel);
        const abs = path.join(root, rel);
        let st: fs.Stats;
        try {
          st = await fs.promises.stat(abs);
        } catch {
          continue;
        }
        const mtime = Math.round(st.mtimeMs);
        const known = this.files.get(rel);
        if (known && known.size === st.size && known.mtime === mtime) continue;
        let facts: GoodreadsPageFacts | null = null;
        try {
          facts = goodreadsPageFacts((await unbrotli(await fs.promises.readFile(abs))).toString());
        } catch {
          // unreadable file: no book
        }
        this.files.set(rel, { size: st.size, mtime, facts });
        await nextTurn();
      }
    }
    for (const rel of [...this.files.keys()]) if (!seen.has(rel)) this.files.delete(rel);
  }
}
