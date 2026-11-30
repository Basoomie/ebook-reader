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
import { parseBwDetail, parseBwList, type Candidate } from '../stage4/parse';
import { closeTitles, pickByVolume, pyQuote } from '../stage4/pick';
import type { FetchQueue } from '../stage4/queue';
import { parseName, type NameFacts } from './identify-names';

/** The fetcher that reaches AniList (its host, and JSON request bodies). */
export const ANILIST_FETCHER_VERSION = '1.6.0';
export const ANILIST_URL = 'https://graphql.anilist.co';
export const ANILIST_QUERY = `query ($s: String) { Page(perPage: 5) { media(search: $s, type: MANGA) { id format title { romaji english native } synonyms staff(perPage: 8) { edges { role node { name { full native } } } } } } }`;
/** Below every cleanup request but stage 4's own refreshes (the import waits on these). */
const PRIORITY = -1;

export type Names = NameFacts & { series: string | null };

export interface Identity {
  how: 'library' | 'bookwalker';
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
  step: 'start' | 'anilist' | 'search' | 'series' | 'detail' | 'image' | 'decided';
  native?: string | null;
  query?: string;
  req?: { anilist?: number; search?: number; series?: number; detail?: number; image?: number };
  pick?: { url: string; title: string } | null;
  detail?: { title: string; credits: { role: string; name: string }[]; image: string | null };
  firstHash?: string | null;
  identity?: Identity | null;
  /** Why the book waits for you (null: identified). */
  held?: string | null;
}

/** A manga book of either library, as the identification reads it. */
export interface LibraryManga {
  series: string;
  authors: string[];
}

/** The key two names are compared by (width, case, spaces and marks folded). */
export function nameKey(s: string): string {
  return s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s・·、。,.!?！？~〜～:：\-‐―—'"「」『』()（）[\]【】＜＞<>]+/g, '');
}

/** The credits that make a manga's authors (manga D2: 原作 and 漫画/作画; never キャラクター原案). */
const AUTHOR_ROLE = /^(著者|著|作|原作|漫画|まんが|マンガ|作画|画|作・画|作画・原作|原作・漫画)$/;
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
  const k = nameKey(n.title);
  if (!k) return null;
  const hits = manga.get(k) ?? [];
  const people = new Set(hits.map((h) => h.authors.join('&')));
  if (!hits.length || people.size !== 1) return null;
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
 * stage 4's BOOK☆WALKER pick for a book's title and volume, among close titles (pure). A search
 * (its first 8 results, as stage 4: recommendations follow) may pick a series, whose list is read
 * next (BOOK☆WALKER's search shows a manga's volumes as one series result: 「夏目友人帳」 for
 * 「夏目友人帳 9」, measured at stop 1); a series list picks among its volumes only.
 */
export function pickRecord(
  query: string,
  results: Candidate[],
  seriesList = false,
): Candidate | null {
  if (seriesList) {
    const vols = results.filter(isRecord);
    return pickByVolume(query, closeTitles(query, vols), false, true);
  }
  return pickByVolume(query, closeTitles(query, results.slice(0, 8)), false, isRecord);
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

/** The first page of a converted EPUB (calibre's comic output names its pages in order). */
export async function firstPageHash(epub: string): Promise<string | null> {
  if (!fs.existsSync(epub)) return null;
  const zip = await ZipFile.open(epub, openSourceFile);
  try {
    const pics = zip.entries
      .filter((e) => /\.(jpe?g|png|gif|webp|avif)$/i.test(e.name) && !/cover_image/i.test(e.name))
      .sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true }));
    if (!pics.length) return null;
    return await pictureHash(await zip.readBytes(pics[0], 64 * 1024 * 1024));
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
  /** Whether the fetcher reaches AniList (1.6.0). */
  anilist: () => boolean;
  libraryId: string;
}

const done = (s: string | null) => s === 'done' || s === 'gone' || s === 'failed';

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
  if (st.step === 'decided') return st;
  if (st.step === 'start') {
    const lib = libraryIdentity(n, d.manga());
    if (lib) return { ...st, step: 'decided', identity: lib, held: webpage ? 'webpage' : null };
    if (!n.title) return hold('Its names give no title');
    if (!n.japanese && n.series && d.anilist()) {
      const id = q.enqueue(
        {
          site: 'anilist',
          key: `anilist:${nameKey(anilistQuery(n.series))}`,
          url: ANILIST_URL,
          method: 'POST',
          body: JSON.stringify({ query: ANILIST_QUERY, variables: { s: anilistQuery(n.series) } }),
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
    if (id !== undefined && !done(q.requestState(id))) return st;
    const native = id !== undefined ? anilistNative(q.readAnswer(id)) : null;
    const base = native && !n.japanese ? native : n.title;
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
    if (!done(q.requestState(id))) return st;
    const body = q.readAnswer(id);
    const pick = body ? pickRecord(st.query!, parseBwList(body), list) : null;
    if (!pick)
      return hold(
        list
          ? 'The store’s series list has no volume with its title and number'
          : 'No store record has its title and volume',
      );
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
    if (!done(q.requestState(id))) return st;
    const body = q.readAnswer(id);
    if (!body) return hold('The store record could not be read');
    const det = parseBwDetail(body);
    const image = /<meta property="og:image" content="([^"]+)"/.exec(String(body))?.[1] ?? null;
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
  if (!done(q.requestState(id))) return st;
  const cover = q.readAnswer(id);
  const coverHash = cover ? await pictureHash(cover) : null;
  const firstHash = st.firstHash ?? (await firstPageHash(epubFile));
  const distance = coverHash && firstHash ? hashDistance(coverHash, firstHash) : null;
  const record = { url: st.pick!.url, title: st.detail!.title, distance };
  if (distance === null || distance > d.coverMaxBits)
    return {
      ...st,
      firstHash,
      step: 'decided',
      identity: null,
      held:
        distance === null
          ? 'The store record’s cover could not be compared with its first page'
          : `The store record’s cover is not its first page (${distance} bits apart)`,
      pick: { url: record.url, title: record.title },
    };
  const uuid = /bookwalker\.jp\/de([0-9a-f-]{36})/.exec(record.url)?.[1];
  const authors = authorsOf(st.detail!.credits);
  return {
    ...st,
    firstHash,
    step: 'decided',
    held: webpage ? 'webpage' : null,
    identity: {
      how: 'bookwalker',
      title: st.detail!.title,
      authors: authors.length ? authors : n.authors,
      series: (st.native && !n.japanese ? st.native : n.title) || null,
      seriesIndex: n.volume,
      ...(uuid ? { identifiers: { bookwalker: uuid } } : {}),
      record,
    },
  };
}

/** What AniList is asked for a series folder's name: the name without its volume marks. */
export function anilistQuery(series: string): string {
  return parseName(series).title || series;
}
