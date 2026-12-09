/**
 * The editions of one book in other languages, and its manga adaptations: the pure rules
 * (design docs/design/ln-original-links.md, measured at stop 0 and build step 1).
 *
 * Translations are tied volume to volume:
 * - a RanobeDB book is one volume in every language (its releases carry each language's title
 *   and ISBN): an English book reaches it by its ISBN, its title, or RanobeDB's search for its
 *   title, always with the printed volume number checked; the Japanese books are those that
 *   carry its id, or one of its Japanese ISBNs, or its Japanese title;
 * - literature: the English book's own Goodreads page names its work's original title, which
 *   is a Japanese book's title (never a manga's).
 * Manga adaptations are tied series to series (a manga volume is not a novel volume).
 */

const SMALL_KANA: Record<string, string> = {
  ぁ: 'あ',
  ぃ: 'い',
  ぅ: 'う',
  ぇ: 'え',
  ぉ: 'お',
  っ: 'つ',
  ゃ: 'や',
  ゅ: 'ゆ',
  ょ: 'よ',
  ゎ: 'わ',
  ァ: 'ア',
  ィ: 'イ',
  ゥ: 'ウ',
  ェ: 'エ',
  ォ: 'オ',
  ッ: 'ツ',
  ャ: 'ヤ',
  ュ: 'ユ',
  ョ: 'ヨ',
  ヮ: 'ワ',
};

/**
 * A title or series name compared: NFKC, lower case, spaces and punctuation out, small kana as
 * large (old kana: Goodreads writes 坊つちやん, the library 坊っちゃん).
 */
export function normTitle(s: string | null | undefined): string {
  return (s ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[ぁぃぅぇぉっゃゅょゎァィゥェォッャュョヮ]/gu, (c) => SMALL_KANA[c] ?? c)
    .replace(/[\s\p{P}\p{S}ー]/gu, '');
}

/** A series name compared (a comic edition's own marks at its end aside: @COMIC, THE COMIC). */
export function seriesKey(s: string | null | undefined): string {
  return normTitle(s).replace(/(?:thecomic|comic|コミック)$/u, '');
}

const ROMAN: Record<string, number> = {
  i: 1,
  ii: 2,
  iii: 3,
  iv: 4,
  v: 5,
  vi: 6,
  vii: 7,
  viii: 8,
  ix: 9,
  x: 10,
  xi: 11,
  xii: 12,
  xiii: 13,
  xiv: 14,
  xv: 15,
  xvi: 16,
  xvii: 17,
  xviii: 18,
  xix: 19,
  xx: 20,
};

/**
 * The volume number an English title prints ("Vol. 3", "Volume 4", "Book 2", "Part 1" … "#4",
 * or a last number/Roman numeral after a colon or a dash: "Arc 1 Volume 4" is 4). Null when none.
 */
export function englishVolume(title: string | null | undefined): number | null {
  const t = (title ?? '').normalize('NFKC');
  const all = [
    ...t.matchAll(/(?:\b(?:vol(?:ume)?|book|part|no)\.?\s*|#)(\d+(?:\.\d+)?|[ivx]{1,5})\b/gi),
  ];
  const m = all.length ? all[all.length - 1] : null;
  if (m) return toNumber(m[1]);
  const end = /[\s:\-–—,]\s*(\d{1,3}(?:\.\d)?|[IVX]{1,5})\s*(?:\)|$)/u.exec(t);
  return end ? toNumber(end[1]) : null;
}

function toNumber(s: string): number | null {
  if (/^\d/u.test(s)) return Number(s);
  return ROMAN[s.toLowerCase()] ?? null;
}

// ------------------------------------------------------------------ RanobeDB answers

export interface RdbRelease {
  lang: string;
  isbn: string | null;
  title: string;
}

export interface RdbBookInfo {
  id: number;
  /** The book's own Japanese title (title_orig, else title when its language is Japanese). */
  jaTitle: string | null;
  releases: RdbRelease[];
}

type Obj = Record<string, unknown>;
const obj = (x: unknown): Obj =>
  x && typeof x === 'object' && !Array.isArray(x) ? (x as Obj) : {};
const arr = (x: unknown): unknown[] => (Array.isArray(x) ? x : []);
const str = (x: unknown): string | null => (typeof x === 'string' && x !== '' ? x : null);

/** ranobedb.org/api/v0/book/<id>: the book with every release. */
export function parseRdbBook(body: string): RdbBookInfo | null {
  let j: unknown;
  try {
    j = JSON.parse(body);
  } catch {
    return null;
  }
  const b = obj(obj(j).book);
  const id = Number(b.id);
  if (!Number.isFinite(id) || id <= 0) return null;
  const lang = str(b.lang);
  const jaTitle = str(b.title_orig) ?? (lang === 'ja' ? str(b.title) : null);
  const releases = arr(b.releases).map((x) => {
    const r = obj(x);
    return { lang: str(r.lang) ?? '', isbn: isbn13(str(r.isbn13)), title: str(r.title) ?? '' };
  });
  return { id, jaTitle, releases };
}

/** ranobedb.org/api/v0/books?q=…: the hits (id, title, language). */
export function parseRdbSearch(body: string): { id: number; title: string }[] {
  let j: unknown;
  try {
    j = JSON.parse(body);
  } catch {
    return [];
  }
  return arr(obj(j).books)
    .map((x) => {
      const h = obj(x);
      return { id: Number(h.id), title: str(h.title) ?? str(h.title_orig) ?? '' };
    })
    .filter((h) => Number.isFinite(h.id) && h.id > 0 && h.title !== '');
}

/** An ISBN as 13 digits (an ISBN-10 converted), or null. */
export function isbn13(v: string | null | undefined): string | null {
  const s = (v ?? '').replace(/[^0-9Xx]/g, '').toUpperCase();
  if (/^97[89]\d{10}$/u.test(s)) return s;
  if (!/^\d{9}[\dX]$/u.test(s)) return null;
  const core = `978${s.slice(0, 9)}`;
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += Number(core[i]) * (i % 2 === 0 ? 1 : 3);
  return core + String((10 - (sum % 10)) % 10);
}

export interface EnglishBook {
  title: string;
  seriesIndex: number | null;
  isbns: string[];
}

/** The English book's volume: the number its title prints, else its series index. */
export function englishBookVolume(b: EnglishBook): number | null {
  return (
    englishVolume(b.title) ?? (b.seriesIndex !== null && b.seriesIndex > 0 ? b.seriesIndex : null)
  );
}

/**
 * Whether a RanobeDB book is this English book's volume: one of its English releases carries
 * the book's ISBN or its title, or prints the book's volume number under the search's title
 * (the volume check: Abilities Average "5"/"8" carry vol 6's ISBN, so an ISBN alone never
 * decides when the numbers differ).
 */
export function rdbIsEnglishBook(
  info: RdbBookInfo,
  b: EnglishBook,
): 'isbn' | 'title' | 'volume' | null {
  const en = info.releases.filter((r) => r.lang === 'en');
  if (en.length === 0) return null;
  const vol = englishBookVolume(b);
  const volOk = (r: RdbRelease) => {
    const rv = englishVolume(r.title);
    return vol === null || rv === null || rv === vol;
  };
  const isbns = new Set(b.isbns.map(isbn13).filter((x): x is string => x !== null));
  const t = normTitle(b.title);
  if (en.some((r) => r.isbn !== null && isbns.has(r.isbn) && volOk(r))) return 'isbn';
  if (en.some((r) => normTitle(r.title) === t)) return 'title';
  if (
    vol !== null &&
    en.some((r) => englishVolume(r.title) === vol && sameSeriesWords(r.title, b.title))
  )
    return 'volume';
  return null;
}

/** Two English volume titles of one series: the same words before the volume number. */
function sameSeriesWords(a: string, b: string): boolean {
  const head = (s: string) =>
    normTitle(
      s
        .normalize('NFKC')
        .replace(/(?:\b(?:vol(?:ume)?|book|part|no)\.?\s*|#)(\d+(?:\.\d+)?|[ivx]{1,5})\b.*$/i, '')
        .replace(/[\s:\-–—,]\s*(\d{1,3}(?:\.\d)?|[IVX]{1,5})\s*(?:\)|$)/u, ''),
    );
  const x = head(a);
  const y = head(b);
  if (x.length < 4 || y.length < 4) return false;
  return x === y || x.startsWith(y) || y.startsWith(x);
}

/**
 * The search hits worth a book answer for this English book: hits printing its volume number
 * (or none) whose title shares the series words, best first (exact title first).
 */
export function searchPicks(hits: { id: number; title: string }[], b: EnglishBook): number[] {
  const vol = englishBookVolume(b);
  const t = normTitle(b.title);
  const ok = hits.filter((h) => {
    if (normTitle(h.title) === t) return true;
    const hv = englishVolume(h.title);
    return vol !== null && hv === vol && sameSeriesWords(h.title, b.title);
  });
  ok.sort((x, y) => Number(normTitle(y.title) === t) - Number(normTitle(x.title) === t));
  return ok.slice(0, 2).map((h) => h.id);
}

/** A Japanese book of the library, as the rules see it. */
export interface JapaneseBook {
  id: string;
  title: string;
  rdbIds: number[];
  isbns: string[];
  manga: boolean;
}

export interface JapaneseIndex {
  byRdb: Map<number, JapaneseBook[]>;
  byIsbn: Map<string, JapaneseBook[]>;
  byTitle: Map<string, JapaneseBook[]>;
  /** Books in parts (上/中/下, 前編/後編, 第N部 at the end) under the title without the mark. */
  byWhole: Map<string, JapaneseBook[]>;
}

const PART_MARK = /[\s\u3000]*[（(〈【[]?(?:上|中|下|前編|中編|後編|上巻|中巻|下巻)[）)〉】\]]?$/u;

/** A title without a part mark at its end, or null when it has none. */
export function wholeTitle(t: string): string | null {
  const n = t.normalize('NFKC').trim();
  const w = n.replace(PART_MARK, '');
  return w !== n && w.length >= 1 ? w : null;
}

export function japaneseIndex(books: Iterable<JapaneseBook>): JapaneseIndex {
  const ix: JapaneseIndex = {
    byRdb: new Map(),
    byIsbn: new Map(),
    byTitle: new Map(),
    byWhole: new Map(),
  };
  const add = <K>(m: Map<K, JapaneseBook[]>, k: K, b: JapaneseBook) => {
    const l = m.get(k);
    if (l) l.push(b);
    else m.set(k, [b]);
  };
  for (const b of books) {
    if (b.manga) continue; // a manga is never a novel's translation (まんがで読破)
    for (const r of b.rdbIds) add(ix.byRdb, r, b);
    for (const i of b.isbns) {
      const v = isbn13(i);
      if (v) add(ix.byIsbn, v, b);
    }
    const t = normTitle(b.title);
    if (t.length >= 2) add(ix.byTitle, t, b);
    const w = wholeTitle(b.title);
    if (w && normTitle(w).length >= 2) add(ix.byWhole, normTitle(w), b);
  }
  return ix;
}

/**
 * The Japanese books of one RanobeDB book: every copy carrying its id; else those with one of
 * its Japanese ISBNs; else those whose title is its Japanese title.
 */
export function japaneseBooksOf(
  info: RdbBookInfo,
  ix: JapaneseIndex,
): { book: JapaneseBook; how: string }[] {
  const out = new Map<string, { book: JapaneseBook; how: string }>();
  for (const b of ix.byRdb.get(info.id) ?? []) out.set(b.id, { book: b, how: 'ranobedb' });
  for (const r of info.releases) {
    if (r.lang !== 'ja' || !r.isbn) continue;
    for (const b of ix.byIsbn.get(r.isbn) ?? []) {
      // A book carrying another RanobeDB book's id is that book.
      if (b.rdbIds.length && !b.rdbIds.includes(info.id)) continue;
      if (!out.has(b.id)) out.set(b.id, { book: b, how: 'isbn' });
    }
  }
  const titles = new Set<string>();
  if (info.jaTitle) titles.add(normTitle(info.jaTitle));
  for (const r of info.releases) if (r.lang === 'ja' && r.title) titles.add(normTitle(r.title));
  for (const t of titles) {
    for (const b of ix.byTitle.get(t) ?? []) {
      if (b.rdbIds.length && !b.rdbIds.includes(info.id)) continue;
      if (!out.has(b.id)) out.set(b.id, { book: b, how: 'title' });
    }
  }
  return [...out.values()];
}

// ------------------------------------------------------------------ Goodreads

/**
 * The original title of the work of a Goodreads page's own book (`Work.details.originalTitle`,
 * often "こころ [Kokoro]": the bracketed romanisation is dropped). Null when the page has none
 * or isn't the wanted book.
 */
export function goodreadsOriginalTitle(html: string, wantId: string | null): string | null {
  const m = /<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/u.exec(html);
  if (!m) return null;
  let ap: Obj;
  try {
    ap = obj(obj(obj(obj(JSON.parse(m[1])).props).pageProps).apolloState);
  } catch {
    return null;
  }
  for (const [k, v0] of Object.entries(ap)) {
    const v = obj(v0);
    if (!k.startsWith('Book:') || !v.title || !v.details) continue;
    if (wantId !== null && String(v.legacyId) !== wantId) continue;
    const work = obj(ap[String(obj(v.work).__ref ?? '')]);
    const orig = str(obj(work.details).originalTitle);
    if (!orig) return null;
    return orig.replace(/\s*\[[^\]]*\]\s*$/u, '').trim() || null;
  }
  return null;
}

/** The Japanese books whose title is this one: the same title, else its parts (上/下). */
export function japaneseByTitle(t: string, ix: JapaneseIndex): JapaneseBook[] {
  const k = normTitle(t);
  return ix.byTitle.get(k) ?? ix.byWhole.get(k) ?? [];
}

/** A title written in Japanese (kana, or kanji only with a Japanese book to match). */
export function japaneseScript(t: string): boolean {
  return /[\u3040-\u30ff\u4e00-\u9fff]/u.test(t);
}

// ------------------------------------------------------------------ manga adaptations

export interface SeriesFacts {
  /** The reader's series id. */
  id: number;
  name: string;
  /** The library holding the series' books. */
  libraryId: string;
  authors: string[];
  /** The manga's 原作/著 credits from its own store page (BOOK☆WALKER), when read. */
  originalCredits?: string[];
}

const personKey = (s: string) => normTitle(s);

/** The novel's and the manga's authors meet: one credit equals or contains the other's name. */
export function authorsMeet(novel: readonly string[], manga: readonly string[]): boolean {
  const n = novel.map(personKey).filter((x) => x.length >= 2);
  const m = manga.map(personKey).filter((x) => x.length >= 2);
  return n.some((a) => m.some((x) => x === a || x.includes(a) || a.includes(x)));
}

/**
 * The novel series each manga series adapts (build step 1, docs section 9):
 * - the same name (series keys equal) or one name starting the other (3+ characters);
 * - a shared author, or, for the same name only, a store credit naming the novel's author as
 *   the manga's 原作 (or the manga's author among the novel's);
 * - each manga series takes the novel series with its own name first, else the nearest;
 * - a manga series whose name only starts the novel's is left out when another manga series
 *   has the novel's own name (To LOVEる -とらぶる- beside the ダークネス novel).
 */
export function mangaAdaptations(
  novels: readonly SeriesFacts[],
  mangas: readonly SeriesFacts[],
): { novel: SeriesFacts; manga: SeriesFacts; how: 'name' | 'prefix' | 'credit' }[] {
  const nk = novels.map((n) => ({ n, key: seriesKey(n.name) }));
  const mangaKeys = mangas.map((m) => seriesKey(m.name));
  const out: { novel: SeriesFacts; manga: SeriesFacts; how: 'name' | 'prefix' | 'credit' }[] = [];
  for (const m of mangas) {
    const key = seriesKey(m.name);
    if (key.length < 2) continue;
    const eq = nk.filter((x) => x.key === key);
    let pick: { n: SeriesFacts; how: 'name' | 'prefix' | 'credit' } | null = null;
    const eqAuthor = eq.find((x) => authorsMeet(x.n.authors, m.authors));
    if (eqAuthor) pick = { n: eqAuthor.n, how: 'name' };
    else {
      // The manga credits a novel's author as its 原作, or both credit the same 原作 (まどマギ:
      // the novel's page 原作 Magica Quartet, the manga by Magica Quartet).
      const eqCredit = eq.find(
        (x) =>
          authorsMeet(x.n.authors, m.originalCredits ?? []) ||
          authorsMeet(x.n.originalCredits ?? [], [...m.authors, ...(m.originalCredits ?? [])]),
      );
      if (eqCredit) pick = { n: eqCredit.n, how: 'credit' };
    }
    if (!pick && eq.length === 0) {
      const pre = nk
        .filter(
          (x) =>
            x.key.length >= 3 &&
            key.length >= 3 &&
            (key.startsWith(x.key) || x.key.startsWith(key)) &&
            authorsMeet(x.n.authors, m.authors) &&
            // a shorter manga name beside another manga series nearer the novel's own name
            // (To LOVEる -とらぶる- beside 「To LOVEる―とらぶる―ダークネス カラー版」)
            !(x.key.startsWith(key) && mangaKeys.some((k) => k !== key && k.startsWith(x.key))),
        )
        .sort((a, b) => Math.abs(a.key.length - key.length) - Math.abs(b.key.length - key.length));
      if (pre.length) pick = { n: pre[0].n, how: 'prefix' };
    }
    if (pick) out.push({ novel: pick.n, manga: m, how: pick.how });
  }
  return out;
}

/** The 原作/原案/著 credits of a BOOK☆WALKER page (never 漫画/作画/キャラクター原案). */
export function bookwalkerOriginalCredits(html: string): string[] {
  const block = /<dl class="t-c-product-main-data__authors">([\s\S]*?)<\/dl>/u.exec(html);
  if (!block) return [];
  const text = (s: string) =>
    s
      .replace(/<[^>]+>/gu, '')
      .replace(/&amp;/gu, '&')
      .trim();
  const out: string[] = [];
  for (const m of block[1].matchAll(/<dt>([\s\S]*?)<\/dt>\s*<dd>([\s\S]*?)<\/dd>/gu)) {
    const role = text(m[1]);
    if (!/原作|原案|著/u.test(role) || /キャラクター|作画|漫画/u.test(role)) continue;
    const names = [...m[2].matchAll(/<a\b[^>]*>([\s\S]*?)<\/a>/gu)].map((a) => text(a[1]));
    for (const n of names.length ? names : [text(m[2])]) if (n) out.push(n);
  }
  return out;
}
