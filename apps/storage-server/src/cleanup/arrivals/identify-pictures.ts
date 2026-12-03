/**
 * Manga part C (manga-library.md "C"; stop 0 answer 3): a converted book is identified before it
 * is added, or it waits for you. The names (identify-names.ts) give a title, a volume and
 * sometimes the people; then, in order:
 *   1. the library: a manga series of either library (manga-library, or a book tagged マンガ or
 *      画像のみ) under the same name gives the series' name and people (a text series of the same
 *      name, the light novel of a manga, never: 狼と香辛料, とらドラ!, さくら荘 in old/);
 *   2. the stores: BOOK☆WALKER's search with the title and volume (an English or romaji series
 *      folder first asks AniList for its Japanese title), stage 4's own pick among the results,
 *      the record's page for its credits and its cover, and the cover compared with the book's
 *      first page (pHash): only a record whose cover is the book's own counts;
 *   3. otherwise the book waits for you (review 'identify'), never added by itself.
 * A saved web page always waits for you (stop 0). Every request goes through the cleanup's fetch
 * queue (the fetch container, its VPN, the sites' pace); nothing here fetches.
 */
import type Database from 'better-sqlite3';
import fs from 'fs';
import sharp from 'sharp';
import { openSourceFile } from '../../calibre/source-fs';
import { ZipFile } from '../../migration/zip-read';
import { phashOfPixels } from '../stage3-images';
import { editionWords } from '../stage3-pictures';
import { parseBwDetail, parseBwList, type Candidate } from '../stage4/parse';
import { closeTitles, pickByVolume, pyQuote } from '../stage4/pick';
import type { FetchQueue } from '../stage4/queue';
import { openbdRequest } from '../wrong-volume/openbd';
import { judgePageIsbns, pageIsbns, parseOpenbdSummaries } from './identify-isbn';
import { parseName, type NameFacts } from './identify-names';
import {
  ndlCandidates,
  ndlNames,
  ndlSearchUrl,
  ndlThumbnailUrl,
  parseNdlPrints,
  type NdlPrint,
} from './identify-ndl';

/** The fetcher that reaches AniList (its host, and JSON request bodies). */
export const ANILIST_FETCHER_VERSION = '1.7.0';
export const ANILIST_URL = 'https://graphql.anilist.co';
export const ANILIST_QUERY = `query ($s: String) { Page(perPage: 5) { media(search: $s, type: MANGA) { id format title { romaji english native } synonyms staff(perPage: 8) { edges { role node { name { full native } } } } } } }`;
/** Below every cleanup request but stage 4's own refreshes (the import waits on these). */
const PRIORITY = -1;

export type Names = NameFacts & { series: string | null };

export interface Identity {
  how: 'library' | 'bookwalker' | 'ndl' | 'pages';
  title: string;
  authors: string[];
  series: string | null;
  seriesIndex: number | null;
  identifiers?: Record<string, string>;
  /** The store record and how close its cover is to the book's first page (bits of 64). */
  record?: { url: string; title: string; distance: number | null };
}

export interface IdentifyState {
  names: Names;
  step:
    | 'start'
    | 'anilist'
    | 'search'
    | 'series'
    | 'detail'
    | 'image'
    | 'ndl'
    | 'ndlCover'
    | 'pagesCheck'
    | 'pagesOpenbd'
    | 'decided';
  native?: string | null;
  query?: string;
  req?: {
    anilist?: number;
    search?: number;
    series?: number;
    detail?: number;
    image?: number;
    ndl?: number;
    ndlCovers?: { isbn: string; id: number }[];
    /** 12b: openBD asked about the ISBNs its pages print. */
    openbd?: number;
  };
  /**
   * 12b: its first and last pages were sent to the PC to be read (the reason it was held then,
   * and the job); `done` once the text was looked at.
   */
  pages?: { why: string; jobId: number; done?: boolean };
  /** 12b: the valid ISBNs its pages print. */
  pageIsbns?: string[];
  /** Plan 2 P: AniList asked for the series folder's name after its own name found nothing. */
  alt?: boolean;
  /** Plan 2 P: why its own name found nothing (the reason kept if the folder's name doesn't help). */
  altWhy?: string;
  /** Plan H: why the stores could not identify it (kept while NDL Search is asked). */
  ndlWhy?: string;
  /** Plan H: NDL's print records of its work and volume (the covers asked). */
  ndlPrints?: NdlPrint[];
  pick?: { url: string; title: string } | null;
  detail?: { title: string; credits: { role: string; name: string }[]; image: string | null };
  /** The hashes the book's cover may be found under (scanHashes of its first pages). */
  pageHashes?: string[];
  identity?: Identity | null;
  /** Why the book waits for you (null: identified). */
  held?: string | null;
  /** Requests the store refused or the fetcher gave up on, asked again (by request id). */
  tries?: Record<string, number>;
  /** The rules the book was decided by (IDENTIFY_VERSION; absent: 1). */
  v?: number;
}

/** A manga book of either library, as the identification reads it. */
export interface LibraryManga {
  series: string;
  authors: string[];
}

/**
 * One spelling per series (pure): a series whose nameKey is known takes the known spelling;
 * an unknown one becomes the known spelling for later books (stop 3, 2026-12-01: とらドラ! and
 * とらドラ！, 捏造トラップ-NTR and 捏造トラップ−NTR− became two series each).
 */
export function oneSpelling(known: Map<string, string>, series: string): string {
  const k = nameKey(series);
  if (!k) return series;
  const s = known.get(k);
  if (s) return s;
  known.set(k, series);
  return series;
}

/** The key two names are compared by (width, case, spaces and marks folded). */
export function nameKey(s: string): string {
  return (
    s
      .normalize('NFKC')
      .toLowerCase()
      // キス×シス, キスｘシス, Kiss×sis: one name (plan J).
      .replace(/×/g, 'x')
      .replace(/[\s・·、。,.!?！？~〜～:：\-‐―—−'"「」『』()（）[\]【】＜＞<>]+/g, '')
  );
}

/**
 * The edition words that make another book in a volume's key: colour, and a book of another
 * shape (several volumes in one, or a part of one). Bonus and printing words (特典, 描き下ろし,
 * 限定版, 新装版…) are left out: a store's title names them where the library's title doesn't, and
 * a copy must still meet the library's copy of its volume.
 */
const KEY_EDITIONS = new Set([
  'カラー',
  'フルカラー',
  'パートカラー',
  '合本',
  '分冊',
  '単話',
  '連載版',
  '総集編',
  'セット',
]);

/**
 * A volume's key: its series (by name key), number and edition (plan B, 2026-12-01: カラー版 3 and
 * the ordinary 3 are two books). The ordinary edition has no word, whatever a store calls it
 * (モノクロ版 is the ordinary edition beside a カラー版), so an ordinary copy always meets the
 * ordinary one.
 */
export function volumeKey(series: string, index: number, editionText = ''): string {
  const ed = editionWords(`${editionText} ${series}`).filter((w) => KEY_EDITIONS.has(w));
  // The edition counts once, whether the series name or the title carries it
  // (「… カラー版」 the series, or 「… カラー版 1」 the title of the ordinary series' book).
  let base = series.normalize('NFKC');
  for (const w of [...KEY_EDITIONS].sort((a, b) => b.length - a.length))
    base = base.split(`${w}版`).join('').split(w).join('');
  return `vol:${nameKey(base) || nameKey(series)}#${index}${ed.length ? `|${ed.join(',')}` : ''}`;
}

/** The bonus marks a store may put on every volume of a series (plan 2 decision 1). */
const LIST_BONUS = new Set([
  '特典',
  '描き下ろし',
  '描きおろし',
  '小冊子',
  'ショートストーリー',
  '小説付',
]);

/** The keys an identity is one volume under: its series, number and edition, and its store id. */
export function identityKeys(id: Identity): string[] {
  const out: string[] = [];
  if (id.series && id.seriesIndex !== null)
    out.push(volumeKey(id.series, id.seriesIndex, id.title));
  if (id.identifiers?.bookwalker) out.push(`bw:${id.identifiers.bookwalker}`);
  return out;
}

/** The credits that make a manga's authors (manga D2: 原作 and 漫画/作画; never キャラクター原案). */
const AUTHOR_ROLE = /^(著者|著|作|原作|漫画|まんが|マンガ|作画|画|作・画|作画・原作|原作・漫画)$/;
/**
 * A store record's title as the book's: the store's notes on its listing (【最終巻】, 【最新刊】:
 * the last or newest volume on sale) are not the book's title. Edition marks (【カラー版】,
 * 【合本版】) stay: they are the book's.
 */
export function bookTitle(storeTitle: string): string {
  return storeTitle.replace(/[【[]\s*(?:最終巻|最新刊)\s*[】\]]/g, '').trim();
}

export function authorsOf(credits: { role: string; name: string }[]): string[] {
  const out: string[] = [];
  for (const c of credits)
    if (AUTHOR_ROLE.test(c.role.trim()) && !out.includes(c.name.trim())) out.push(c.name.trim());
  return out;
}

/** The volume a book's names give, as text for a search ("14", "上"). */
export function volumeText(n: Names): string {
  return n.part ?? (n.volume !== null ? String(n.volume) : '');
}

/**
 * The library's identity of a book: a manga series under the same name (pure). Several series
 * of that name with other people: none (the stores decide).
 */
export function libraryIdentity(n: Names, manga: Map<string, LibraryManga[]>): Identity | null {
  // Plan 2 M (2026-12-01): the series folder's name too, when it is exactly a library manga
  // series (「Fairy Tail/フェアリーテイル 第01巻」: the library's FAIRY TAIL). Only an exact name
  // counts, so a plain grouping folder (old/, Discord/) never names a series.
  const named = (name: string) => {
    const k = nameKey(name);
    const hits = k ? (manga.get(k) ?? []) : [];
    const people = new Set(hits.map((h) => h.authors.join('&')));
    return hits.length && people.size === 1 ? hits : null;
  };
  const hits = named(n.title) ?? (n.series ? named(anilistQuery(n.series)) : null);
  if (!hits) return null;
  // Plan 2 O: a book whose names carry a key edition (カラー, 合本…) the library series lacks is
  // another edition: the stores decide (the カラー版 records), never the ordinary series.
  const own = new Set(editionWords(hits[0].series).filter((w) => KEY_EDITIONS.has(w)));
  if (bookEditions(n).some((w) => KEY_EDITIONS.has(w) && !own.has(w))) return null;
  const vol = volumeText(n);
  return {
    how: 'library',
    title: vol ? `${hits[0].series} ${vol}` : hits[0].series,
    authors: hits[0].authors,
    series: hits[0].series,
    seriesIndex: n.volume,
  };
}

const isRecord = (c: Candidate) => /\/de[0-9a-f-]{20,}/.test(c[0]);

/**
 * Each BOOK☆WALKER search result's category, by its link (pure): the tag beside its title
 * (「マンガ」, 「ラノベ」, 「文芸」, 「新文芸」, 「実用」…). Plan G (2026-12-01): 「狼と香辛料 10」 took the
 * light novel's series list (電撃文庫), 「日常 1」 「異能バトルは日常系のなかで」's.
 */
export function parseBwKinds(body: Buffer | string): Map<string, string> {
  const h = typeof body === 'string' ? body : body.toString('utf8');
  const out = new Map<string, string>();
  for (const item of h.split('class="m-book-item ').slice(1)) {
    const url =
      /<a href="(https:\/\/bookwalker\.jp\/(?:de[0-9a-f-]{20,}|series\/\d+\/list)\/)"\s+class="m-book-item__title"/.exec(
        item,
      )?.[1];
    const tag = /class="a-tag-[A-Za-z-]+">\s*([^<]+?)\s*</.exec(item)?.[1];
    if (url && tag && !out.has(url)) out.set(url, tag);
  }
  return out;
}

/** A store title as a work's name: its labels in brackets and its numbers set aside. */
function workKey(t: string): string {
  return nameKey(
    t
      .normalize('NFKC')
      .replace(/[(（][^)）]*[)）]/g, ' ')
      .replace(/第?\d+巻?/g, ' '),
  );
}

/**
 * stage 4's BOOK☆WALKER pick for a book's title and volume, among close titles (pure). A search
 * (its first 8 results, as stage 4: recommendations follow) may pick a series, whose list is read
 * next (BOOK☆WALKER's search shows a manga's volumes as one series result: 「夏目友人帳」 for
 * 「夏目友人帳 9」, measured at stop 1); a series list picks among its volumes only.
 */
export function pickRecord(
  query: string,
  results: Candidate[],
  seriesList = false,
  /** The title without its volume: a series result is compared with it (a series has no number). */
  base: string = query,
  /**
   * The edition words of the book's names (D1's `editionWords`): a record or series naming another
   * set is another edition (stop 1: an ordinary To LOVEる 8 took the カラー版 8, whose digital
   * cover is the same jacket art, so the cover check can't tell them apart).
   */
  editions: string[] = editionWords(query),
  /**
   * Plan G: the search results' categories (parseBwKinds); a result another category tags
   * (light novel, prose…) is never the manga's.
   */
  kinds?: Map<string, string>,
  /**
   * Plan J: other names of the work (the folder's English name beside the Japanese one AniList
   * gives: 「Pandora Hearts」 is BOOK☆WALKER's 「PandoraHearts」, which 「パンドラハーツ」 never met).
   */
  aliases: string[] = [],
): Candidate | null {
  const sameEdition = (c: Candidate) => editionWords(c[1]).join('|') === editions.join('|');
  const pool = kinds ? results.filter((c) => (kinds.get(c[0]) ?? 'マンガ') === 'マンガ') : results;
  if (!seriesList) {
    // Plan G: the work itself, by its own name, wherever it stands among the results (「ドラえもん
    // （てんとう虫コミックス）」 came 9th, after 「大長編ドラえもん」; 「男子高校生の日常」 1st, yet a
    // record 「…男子高校生たちの日常 1巻」 won): a record of that name with the number, else the
    // series of that name.
    const own = new Set([base, ...aliases].map(workKey).filter(Boolean));
    const same = pool.filter((c) => sameEdition(c) && own.has(workKey(c[1])));
    const record = pickByVolume(query, same.filter(isRecord), false, true);
    if (record) return record;
    const series = same.find((c) => !isRecord(c));
    if (series) return series;
  }
  if (seriesList) {
    // Plan 2 decision 1 (2026-12-01): a list whose every volume carries the same bonus or printing
    // mark the book lacks (「citrus: 1【特典付】」…) is the store's marking of the series, not another
    // edition: its volumes count. Never a key edition (カラー, 合本…): that is another book.
    const records = pool.filter(isRecord);
    const marks = records.map((c) => editionWords(c[1]).join('|'));
    const listMark =
      records.length >= 2 && marks.every((m) => m === marks[0]) && marks[0] !== editions.join('|')
        ? editionWords(records[0][1])
        : null;
    const listOnly =
      listMark &&
      editions.every((w) => listMark.includes(w)) &&
      listMark.every((w) => editions.includes(w) || LIST_BONUS.has(w));
    const vols = pool.filter((c) => isRecord(c) && (sameEdition(c) || !!listOnly));
    // Plan L: the volumes named as the work, by their numbers (closeTitles refused every
    // 「ドラえもん（１０）」 to 「ドラえもん（４５）」 for 「ドラえもん 10」-「ドラえもん 45」: a two-digit
    // number outweighs a short title's letter pairs), then the close titles as before.
    const own = new Set([base, ...aliases].map(workKey).filter(Boolean));
    const named = vols.filter((c) => own.has(workKey(c[1])));
    return (
      pickByVolume(query, named, false, true) ??
      pickByVolume(query, closeTitles(query, vols), false, true)
    );
  }
  // A series result compared with the numbered query fails a two-digit volume (「ソウルイーター 25」
  // against 「ソウルイーター」: 6 of 8 letter pairs, below the bar; stop 1's sample).
  const close = pool
    .slice(0, 8)
    .filter((c) => sameEdition(c) && closeTitles(isRecord(c) ? query : base, [c]).length > 0);
  return pickByVolume(query, close, false, isRecord);
}

/** The edition words a book's names carry: its title, marks and the folder above it. */
export function bookEditions(n: Names): string[] {
  return editionWords([n.title, ...n.marks, n.series ?? ''].join(' '));
}

/** Hamming distance of two 64-bit pHashes (hex). */
export function hashDistance(a: string, b: string): number {
  let n = 0;
  for (let i = 0; i < 16; i++) {
    let x = parseInt(a[i], 16) ^ parseInt(b[i], 16);
    while (x) {
      n += x & 1;
      x >>= 1;
    }
  }
  return n;
}

export async function pictureHash(bytes: Buffer): Promise<string | null> {
  try {
    const { data } = await sharp(bytes, { failOn: 'none', limitInputPixels: 100_000_000 })
      .greyscale()
      .resize(32, 32, { fit: 'fill' })
      .raw()
      .toBuffer({ resolveWithObject: true });
    return phashOfPixels(data);
  } catch {
    return null;
  }
}

/** How many of a book's first pages may hold its cover (an inner title page often comes first). */
export const COVER_PAGES = 3;
/** Cover shapes (width / height) looked for inside a scanned jacket: B6 and tankōbon ~0.70. */
const COVER_ASPECTS = [0.66, 0.7, 0.74];
/** Window positions across a jacket (its front cover is at one end, the back at the other). */
const JACKET_STEPS = 8;
/** A store's own band beside the art (Shueisha's digital strip): that share is cut off. */
const STORE_BAND = 0.18;

/** The picture with its plain margins cut off (a jacket scanned small on a white page). */
async function trimmed(bytes: Buffer): Promise<{ buf: Buffer; w: number; h: number } | null> {
  try {
    const buf = await sharp(bytes, { failOn: 'none', limitInputPixels: 100_000_000 })
      .rotate()
      .trim({ threshold: 30 })
      .toBuffer()
      .catch(() => bytes);
    const m = await sharp(buf, { failOn: 'none', limitInputPixels: 100_000_000 }).metadata();
    if (!m.width || !m.height) return null;
    return { buf, w: m.width, h: m.height };
  } catch {
    return null;
  }
}
async function cropHash(
  t: { buf: Buffer; w: number; h: number },
  left: number,
  width: number,
): Promise<string | null> {
  const l = Math.max(0, Math.min(t.w - 1, Math.round(left)));
  const w = Math.max(1, Math.min(Math.floor(width), t.w - l));
  try {
    const part = await sharp(t.buf, { failOn: 'none', limitInputPixels: 100_000_000 })
      .extract({ left: l, top: 0, width: w, height: t.h })
      .toBuffer();
    return await pictureHash(part);
  } catch {
    return null;
  }
}

/** A picture turned a quarter either way, margins cut (plan I: jackets scanned sideways). */
async function turned(
  bytes: Buffer,
  deg: 90 | 270,
): Promise<{ buf: Buffer; w: number; h: number } | null> {
  try {
    return await trimmed(
      await sharp(bytes, { failOn: 'none', limitInputPixels: 100_000_000 })
        .rotate()
        .rotate(deg)
        .toBuffer(),
    );
  } catch {
    return null;
  }
}

/**
 * The hashes a book's cover may be found under (pure but for the pictures): each of its first
 * pages whole (margins cut), and where a page is a scanned jacket (wider than tall) a window of
 * a cover's shape slid across it (measured at stop 1: page 1 is often the whole jacket, front at
 * either end, or an inner page before it).
 */
export async function scanHashes(pages: Buffer[]): Promise<string[]> {
  const out = new Set<string>();
  for (const page of pages) {
    const t = await trimmed(page);
    if (!t) continue;
    const whole = await pictureHash(t.buf);
    if (whole) out.add(whole);
    if (t.w / t.h > 1.05)
      for (const a of COVER_ASPECTS) {
        const cw = Math.min(t.w, t.h * a);
        for (let k = 0; k <= JACKET_STEPS; k++) {
          const h = await cropHash(t, ((t.w - cw) * k) / JACKET_STEPS, cw);
          if (h) out.add(h);
        }
      }
    // Plan I (2026-12-01): a cover scanned sideways (のんのんびより 2: 14 bits as it is, 4
    // turned): the page turned a quarter either way, whole. (Windows down a turned jacket matched
    // nothing in the measurement and cost ~170 hashes a book on the server's main thread.)
    for (const deg of [90, 270] as const) {
      const r = await turned(page, deg);
      if (!r) continue;
      const whole = await pictureHash(r.buf);
      if (whole) out.add(whole);
    }
  }
  return [...out];
}

/** A store cover's hashes: whole, and without a band on either side (margins cut). */
export async function storeHashes(cover: Buffer): Promise<string[]> {
  const t = await trimmed(cover);
  if (!t) return [];
  const out = new Set<string>();
  for (const h of [
    await pictureHash(t.buf),
    await cropHash(t, 0, t.w * (1 - STORE_BAND)),
    await cropHash(t, t.w * STORE_BAND, t.w * (1 - STORE_BAND)),
  ])
    if (h) out.add(h);
  return [...out];
}

/** The closest two hashes of a store cover and a book's pages (bits of 64), null without both. */
export function coverDistance(store: string[], scan: string[]): number | null {
  if (!store.length || !scan.length) return null;
  let best = 64;
  for (const a of store) for (const b of scan) best = Math.min(best, hashDistance(a, b));
  return best;
}

/** A converted EPUB's first pages (calibre's comic output names its pages in order). */
export async function firstPages(epub: string, n = COVER_PAGES): Promise<Buffer[]> {
  if (!fs.existsSync(epub)) return [];
  const zip = await ZipFile.open(epub, openSourceFile);
  try {
    const pics = zip.entries
      .filter((e) => /\.(jpe?g|png|gif|webp|avif)$/i.test(e.name) && !/cover_image/i.test(e.name))
      .sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true }))
      .slice(0, n);
    const out: Buffer[] = [];
    for (const p of pics) out.push(await zip.readBytes(p, 64 * 1024 * 1024));
    return out;
  } finally {
    await zip.close();
  }
}

/**
 * 12b: a converted EPUB's first `front` and last `back` pages, named 0001.jpg… by their place in
 * the book (a book shorter than both gives each page once).
 */
export async function frontAndBackPages(
  epub: string,
  front: number,
  back: number,
): Promise<{ name: string; data: Buffer }[]> {
  if (!fs.existsSync(epub)) return [];
  const zip = await ZipFile.open(epub, openSourceFile);
  try {
    const pics = zip.entries
      .filter((e) => /\.(jpe?g|png|gif|webp|avif)$/i.test(e.name) && !/cover_image/i.test(e.name))
      .sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true }));
    const picks = new Set<number>();
    for (let i = 0; i < Math.min(front, pics.length); i++) picks.add(i);
    for (let i = Math.max(0, pics.length - back); i < pics.length; i++) picks.add(i);
    const out: { name: string; data: Buffer }[] = [];
    for (const i of [...picks].sort((a, b) => a - b)) {
      const ext = (/\.([a-z]+)$/i.exec(pics[i].name)?.[1] ?? 'jpg')
        .toLowerCase()
        .replace('jpeg', 'jpg');
      out.push({
        name: `${String(i + 1).padStart(4, '0')}.${ext}`,
        data: await zip.readBytes(pics[i], 64 * 1024 * 1024),
      });
    }
    return out;
  } finally {
    await zip.close();
  }
}

/** The Japanese title AniList gives an English or romaji series name (its first manga). */
export function anilistNative(body: Buffer | string | null): string | null {
  if (!body) return null;
  try {
    const j = JSON.parse(String(body)) as {
      data?: { Page?: { media?: { title?: { native?: string | null } }[] } };
    };
    return j.data?.Page?.media?.[0]?.title?.native ?? null;
  } catch {
    return null;
  }
}

export interface IdentifyDeps {
  db: Database.Database;
  queue: FetchQueue;
  /** The libraries' manga series by name key. */
  manga: () => Map<string, LibraryManga[]>;
  /** A cover is the book's own when its pHash is within this many bits of the first page. */
  coverMaxBits: number;
  /** Whether the fetcher reaches AniList (1.7.0). */
  anilist: () => boolean;
  libraryId: string;
}

/**
 * 2 (2026-11-30, stop 2): a failed request never decides a book, and the cover comes from the
 * page's product picture. A book decided "not identified" by an earlier version is looked at
 * again once (never one whose review you decided).
 * 3 (the same day): AniList asked whenever a name has no Japanese (it had waited for a fetcher
 * version read from the last fetcher to report, an older one: never asked).
 * 4 (2026-12-01, the held books' plan): every held book is looked at again too (editions in the
 * volume key, the picture verdict before the library hold, and the rules G-L).
 */
/**
 * 5 (2026-12-01, plan 2): every held book is looked at again with its names read afresh (rules
 * M-Q and the decisions).
 */
export const IDENTIFY_VERSION = 5;

/** A request asked again after it failed waits 10 minutes, doubling, at most 2 hours. */
export const RETRY_MIN_MS = 10 * 60_000;
export const RETRY_MAX_MS = 2 * 60 * 60_000;

/**
 * Whether a request's answer is in. A failed request (refused, or given up after network errors)
 * never decides a book (2026-11-30, stop 2: the cover host was refused and 596 books were held as
 * "no record"): it is put back in line and the book waits for it.
 */
function answered(q: FetchQueue, st: IdentifyState, id: number, now = Date.now()): boolean {
  const s = q.requestState(id);
  if (s === 'done' || s === 'gone') return true;
  if (s === 'failed') {
    const tries = (st.tries ??= {});
    const n = (tries[id] ?? 0) + 1;
    tries[id] = n;
    q.requeue(id, PRIORITY, now, now + Math.min(RETRY_MAX_MS, RETRY_MIN_MS * 2 ** (n - 1)));
  }
  return false;
}

/**
 * One step of a book's identification: what can be decided now is decided; a request asked is
 * waited for (the state says which). Returns the new state.
 */
export async function identifyStep(
  d: IdentifyDeps,
  unitId: number,
  epubFile: string,
  st: IdentifyState,
  webpage: boolean,
): Promise<IdentifyState> {
  const q = d.queue;
  const waiter = { libraryId: d.libraryId, uuid: `unit:${unitId}`, step: 'convert-identify' };
  const n = st.names;
  const vol = volumeText(n);
  const hold = (why: string): IdentifyState => ({
    ...st,
    step: 'decided',
    identity: null,
    held: why,
  });
  // Plan H: before a book the stores could not identify waits, NDL Search's print records.
  const work = () => (workOf(st) || '').replace(/(?<=[゠-ヿ])[xｘＸ](?=[゠-ヿ])/gi, '×').trim();
  const toNdl = (why: string, from: IdentifyState = st): IdentifyState => {
    if (n.volume === null || !work())
      return { ...from, step: 'decided', identity: null, held: why };
    const id = q.enqueue(
      {
        site: 'ndlsearch',
        key: `ndl-print:${work()}`,
        url: ndlSearchUrl(work()),
        priority: PRIORITY,
      },
      waiter,
    ).id;
    return { ...from, step: 'ndl', ndlWhy: why, req: { ...from.req, ndl: id } };
  };
  // Plan 2 P (2026-12-01): its own name finds no record that passes (none, or one whose cover is
  // not its first page), and the series folder has an English or romaji name (「To Love Ru/とらぶる
  // 第01巻」 took To LOVEる ダークネス's list; 「One Week Friends/一週間フレンス 1」): AniList is asked
  // for that name, and the stores searched with its Japanese title (cover check as ever). Once.
  const altOrNdl = (why: string, from: IdentifyState = st): IdentifyState => {
    const s2 = n.series ? anilistQuery(n.series) : '';
    if (
      !from.alt &&
      s2 &&
      !JAPANESE.test(s2) &&
      (n.japanese || nameKey(s2) !== nameKey(anilistSearch(n))) &&
      d.anilist()
    ) {
      const aid = q.enqueue(
        {
          site: 'anilist',
          key: `anilist:${nameKey(s2)}`,
          url: ANILIST_URL,
          method: 'POST',
          body: JSON.stringify({ query: ANILIST_QUERY, variables: { s: s2 } }),
          accept: 'application/json',
          priority: PRIORITY,
        },
        waiter,
      ).id;
      return {
        ...from,
        step: 'anilist',
        alt: true,
        altWhy: why,
        pick: null,
        req: { ...from.req, anilist: aid },
      };
    }
    return toNdl(from.alt && from.altWhy ? from.altWhy : why, from);
  };
  if (st.step === 'decided') return st;
  if (st.step === 'ndl' || st.step === 'ndlCover')
    return ndlStep(d, q, waiter, epubFile, st, webpage);
  if (st.step === 'start') {
    const lib = libraryIdentity(n, d.manga());
    if (lib) return { ...st, step: 'decided', identity: lib, held: webpage ? 'webpage' : null };
    if (!n.title) return hold('Its names give no title');
    if (!n.japanese && d.anilist()) {
      const s = anilistSearch(n);
      const id = q.enqueue(
        {
          site: 'anilist',
          key: `anilist:${nameKey(s)}`,
          url: ANILIST_URL,
          method: 'POST',
          body: JSON.stringify({ query: ANILIST_QUERY, variables: { s } }),
          accept: 'application/json',
          priority: PRIORITY,
        },
        waiter,
      ).id;
      return { ...st, step: 'anilist', req: { anilist: id } };
    }
    st = { ...st, step: 'anilist', req: {} };
  }
  if (st.step === 'anilist') {
    const id = st.req?.anilist;
    if (id !== undefined && !answered(q, st, id)) return { ...st };
    const native = id !== undefined ? anilistNative(q.readAnswer(id)) : null;
    // Plan J: an x between katakana is the × the stores write (AniList: 「キスｘシス」; BOOK☆WALKER:
    // 「キス×シス」).
    if (st.alt && !native) return toNdl(st.altWhy ?? 'No store record has its title and volume');
    const base = (native && (!n.japanese || st.alt) ? native : n.title).replace(
      /(?<=[゠-ヿ])[xｘＸ](?=[゠-ヿ])/gi,
      '×',
    );
    const query = vol ? `${base} ${vol}` : base;
    const sid = q.enqueue(
      {
        site: 'bookwalker',
        key: `search:${query}`,
        url: `https://bookwalker.jp/search/?word=${pyQuote(query)}`,
        priority: PRIORITY,
      },
      waiter,
    ).id;
    return { ...st, step: 'search', native, query, req: { ...st.req, search: sid } };
  }
  if (st.step === 'search' || st.step === 'series') {
    const list = st.step === 'series';
    const id = list ? st.req!.series! : st.req!.search!;
    if (!answered(q, st, id)) return { ...st };
    const body = q.readAnswer(id);
    const base = workOf(st);
    const pick = body
      ? pickRecord(
          st.query!,
          parseBwList(body),
          list,
          base,
          bookEditions(n),
          list ? undefined : parseBwKinds(body),
          [
            ...(n.japanese ? [] : [n.title]),
            ...(st.alt && n.series ? [anilistQuery(n.series)] : []),
          ],
        )
      : null;
    if (!pick) {
      const why = list
        ? 'The store’s series list has no volume with its title and number'
        : 'No store record has its title and volume';
      return altOrNdl(why);
    }
    if (!isRecord(pick)) {
      // A series: its list of volumes next (stage 4's bookwalker-series step).
      const lid = q.enqueue(
        { site: 'bookwalker', key: pick[0], url: pick[0], priority: PRIORITY },
        waiter,
      ).id;
      return { ...st, step: 'series', req: { ...st.req, series: lid } };
    }
    const did = q.enqueue(
      { site: 'bookwalker', key: pick[0], url: pick[0], priority: PRIORITY },
      waiter,
    ).id;
    return {
      ...st,
      step: 'detail',
      pick: { url: pick[0], title: pick[1] },
      req: { ...st.req, detail: did },
    };
  }
  if (st.step === 'detail') {
    const id = st.req!.detail!;
    if (!answered(q, st, id)) return { ...st };
    const body = q.readAnswer(id);
    if (!body) return hold('The store record could not be read');
    const det = parseBwDetail(body);
    // The product picture stage 4 and the edit form use (rimg.bookwalker.jp): the page's og:image
    // is a thumbnail on c.bookwalker.jp, a host the fetcher refuses.
    const img = Array.isArray(det.image) ? (det.image as unknown[])[0] : det.image;
    const image = typeof img === 'string' && img.startsWith('https://') ? img : null;
    const detail = { title: det.title || st.pick!.title, credits: det.credits ?? [], image };
    if (!image) return { ...hold('The store record shows no cover'), detail };
    const iid = q.enqueue(
      { site: 'bookwalker', key: image, url: image, priority: PRIORITY },
      waiter,
    ).id;
    return { ...st, step: 'image', detail, req: { ...st.req, image: iid } };
  }
  // step 'image'
  const id = st.req!.image!;
  if (!answered(q, st, id)) return { ...st };
  const cover = q.readAnswer(id);
  const coverHashes = cover ? await storeHashes(cover) : [];
  const pageHashes = st.pageHashes ?? (await scanHashes(await firstPages(epubFile)));
  const distance = coverDistance(coverHashes, pageHashes);
  const record = { url: st.pick!.url, title: st.detail!.title, distance };
  if (distance === null || distance > d.coverMaxBits)
    return altOrNdl(
      distance === null
        ? 'The store record’s cover could not be compared with its first page'
        : `The store record’s cover is not its first page (${distance} bits apart)`,
      { ...st, pageHashes, pick: { url: record.url, title: record.title } },
    );
  const uuid = /bookwalker\.jp\/de([0-9a-f-]{36})/.exec(record.url)?.[1];
  const authors = authorsOf(st.detail!.credits);
  return {
    ...st,
    pageHashes,
    step: 'decided',
    held: webpage ? 'webpage' : null,
    identity: {
      how: 'bookwalker',
      title: bookTitle(st.detail!.title),
      authors: authors.length ? authors : n.authors,
      series: workOf(st) || null,
      seriesIndex: n.volume,
      ...(uuid ? { identifiers: { bookwalker: uuid } } : {}),
      record,
    },
  };
}

/**
 * Plan H's steps: NDL Search's answer gives the candidates (identify-ndl.ts), their covers are
 * asked, then each is compared with the book's first pages; exactly one ISBN shown is the book.
 */
/**
 * Whether NDL's cover thumbnails are asked (plan H). Off: NDL Search's /thumbnail/ answers the
 * fetcher 403 (live, 2026-12-01: every request, 919 bytes); another cover source is the user's
 * choice (a new fetch host).
 */
export const NDL_COVERS = false;

/** The print records found, for the reason a book waits (「print records: 9784…, 9784…」). */
function printsNamed(prints: NdlPrint[]): string {
  return prints.length
    ? `print record${prints.length > 1 ? 's' : ''} of this volume (ISBN ${prints.map((p) => p.isbn).join(', ')}), but no cover to compare with its first page`
    : 'no print record of this volume';
}

async function ndlStep(
  d: IdentifyDeps,
  q: FetchQueue,
  waiter: { libraryId: string; uuid: string; step: string },
  epubFile: string,
  st: IdentifyState,
  webpage: boolean,
): Promise<IdentifyState> {
  const n = st.names;
  const why = st.ndlWhy ?? 'No store record has its title and volume';
  const hold = (more: string): IdentifyState => ({
    ...st,
    step: 'decided',
    identity: null,
    held: `${why} (NDL Search: ${more})`,
  });
  if (st.step === 'ndl') {
    const id = st.req!.ndl!;
    if (!answered(q, st, id)) return { ...st };
    const prints = parseNdlPrints(q.readAnswer(id) ?? '') ?? [];
    const work = workOf(st) || '';
    const cands = ndlCandidates(prints, work, n.volume, nameKey);
    if (!cands.length) return hold('no print record of this volume');
    // NDL refuses its cover thumbnails to the fetcher (HTTP 403, live 2026-12-01): without a cover
    // to compare, a print record never identifies the book by itself. It is named in the reason.
    if (!NDL_COVERS) return { ...hold(printsNamed(cands)), ndlPrints: cands };
    const covers = cands.map((c) => ({
      isbn: c.isbn,
      id: q.enqueue(
        {
          site: 'ndlsearch',
          key: ndlThumbnailUrl(c.isbn),
          url: ndlThumbnailUrl(c.isbn),
          priority: PRIORITY,
        },
        waiter,
      ).id,
    }));
    return { ...st, step: 'ndlCover', ndlPrints: cands, req: { ...st.req, ndlCovers: covers } };
  }
  // A book asked for covers before they were found refused waits for none of them.
  if (!NDL_COVERS) return hold(printsNamed(st.ndlPrints ?? []));
  const covers = st.req?.ndlCovers ?? [];
  for (const c of covers) if (!answered(q, st, c.id)) return { ...st };
  const pageHashes = st.pageHashes ?? (await scanHashes(await firstPages(epubFile)));
  const shown: { isbn: string; distance: number }[] = [];
  for (const c of covers) {
    const img = q.readAnswer(c.id);
    if (!img) continue;
    const dist = coverDistance(await storeHashes(img), pageHashes);
    if (dist !== null && dist <= d.coverMaxBits) shown.push({ isbn: c.isbn, distance: dist });
  }
  if (!shown.length) return { ...hold('no print record’s cover is its first page'), pageHashes };
  if (shown.length > 1)
    return { ...hold('several print records’ covers are its first page'), pageHashes };
  const p = (st.ndlPrints ?? []).find((x) => x.isbn === shown[0].isbn)!;
  const work = workOf(st) || p.title;
  const authors = ndlNames(p.creators);
  return {
    ...st,
    pageHashes,
    step: 'decided',
    held: webpage ? 'webpage' : null,
    identity: {
      how: 'ndl',
      title: `${work} ${n.volume}`,
      authors: authors.length ? authors : n.authors,
      series: work,
      seriesIndex: n.volume,
      identifiers: { isbn: p.isbn },
      record: {
        url: `https://ndlsearch.ndl.go.jp/search?cs=bib&f-isbn=${p.isbn}`,
        title: p.vol ? `${p.title} ${p.vol}` : p.title,
        distance: shown[0].distance,
      },
    },
  };
}

/**
 * 12b: a held book whose pages were read: the ISBNs they print, asked of openBD, and judged
 * (identify-isbn.ts). Identified, or held again with the reason it was held for and what its
 * pages showed.
 */
export async function pagesIsbnStep(
  d: IdentifyDeps,
  unitId: number,
  st: IdentifyState,
  pagesText: () => import('../../ocr/ocr-text').MokuroDoc | null,
  webpage: boolean,
): Promise<IdentifyState> {
  const q = d.queue;
  const waiter = { libraryId: d.libraryId, uuid: `unit:${unitId}`, step: 'convert-identify' };
  const base = st.pages?.why ?? st.held ?? 'No store record has its title and volume';
  const hold = (more: string): IdentifyState => ({
    ...st,
    step: 'decided',
    identity: null,
    held: `${base} (${more})`,
  });
  if (st.step === 'pagesCheck') {
    const doc = pagesText();
    if (!doc) return hold('its pages could not be read');
    const isbns = pageIsbns(doc);
    if (!isbns.length) return { ...hold('its pages print no ISBN'), pageIsbns: [] };
    const id = q.enqueue(openbdRequest(isbns, PRIORITY), waiter).id;
    return { ...st, step: 'pagesOpenbd', pageIsbns: isbns, req: { ...st.req, openbd: id } };
  }
  const id = st.req!.openbd!;
  if (!answered(q, st, id)) return { ...st };
  const n = st.names;
  const records = parseOpenbdSummaries((q.readAnswer(id) ?? '').toString('utf8'));
  const work = workOf(st) || n.title;
  const j = judgePageIsbns({
    isbns: st.pageIsbns ?? [],
    works: [...new Set([work, n.title, st.native ?? ''].filter(Boolean))],
    volume: n.volume,
    records,
    ndlPrints: st.ndlPrints ?? [],
    key: nameKey,
  });
  if (!j.isbn || !j.record) return hold(j.why ?? 'its pages print no ISBN of this volume');
  return {
    ...st,
    step: 'decided',
    held: webpage ? 'webpage' : null,
    identity: {
      how: 'pages',
      title: n.volume !== null ? `${work} ${n.volume}` : work,
      authors: j.authors.length ? j.authors : n.authors,
      series: n.volume !== null ? work : null,
      seriesIndex: n.volume,
      identifiers: { isbn: j.isbn },
      record: {
        url: `https://ndlsearch.ndl.go.jp/search?cs=bib&f-isbn=${j.isbn}`,
        title: j.record.title,
        distance: null,
      },
    },
  };
}

/** The name of the work a book is searched and filed under: AniList's Japanese title, else its own. */
function workOf(st: IdentifyState): string {
  const n = st.names;
  return st.native && (!n.japanese || st.alt) ? st.native : n.title;
}

const JAPANESE = /[぀-ヿ㐀-鿿]/;

/** What AniList is asked for a series folder's name: the name without its volume marks. */
export function anilistQuery(series: string): string {
  return parseName(series).title || series;
}

/**
 * What AniList is asked for a book with an English or romaji name: its own title (the folder
 * above may be a plain grouping, 「old/NTR Netsuzou Trap」 asked 「old」 at stop 1 and got
 * Oldboy), else the series folder's.
 */
export function anilistSearch(n: Names): string {
  return n.title || (n.series ? anilistQuery(n.series) : '');
}
